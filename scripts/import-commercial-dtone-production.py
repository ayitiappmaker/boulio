#!/usr/bin/env python3
"""Manual, fail-closed DT One production catalog import. Dry run by default."""

import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import subprocess
from urllib.parse import urlencode
from urllib.request import Request, urlopen


PRODUCTION_BASE = "https://dvs-api.dtone.com/v1"
OPERATORS = {"Digicel Haiti": "Digicel", "Natcom Haiti": "Natcom"}
PAGE_SIZE = 50
MAX_PAGES = 20
OTHER_REQUIRED = (
    "required_additional_identifier_fields", "required_beneficiary_fields",
    "required_debit_party_identifier_fields", "required_sender_fields",
    "required_statement_identifier_fields",
)
BENEFIT_UNITS = {
    "CREDITS": "CURRENCY", "DATA": "DATA",
    "TALKTIME": "TIME", "SMS": "QUANTITY",
}


def money(value, label, *, allow_zero=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{label}: missing numeric amount")
    cents = round(value * 100)
    if abs(value * 100 - cents) > 0.000001 or cents < (0 if allow_zero else 1):
        raise ValueError(f"{label}: invalid USD cents")
    return f"{cents // 100}.{cents % 100:02d}"


def valid_benefits(benefits):
    if not isinstance(benefits, list) or not benefits:
        raise ValueError("missing recipient benefits")
    for item in benefits:
        if not isinstance(item, dict) or item.get("type") not in BENEFIT_UNITS or (
            not isinstance(item.get("unit"), str) or not item["unit"]
        ):
            raise ValueError("unsupported recipient benefit")
        if item.get("unit_type") != BENEFIT_UNITS[item["type"]]:
            raise ValueError("unsupported recipient benefit unit")
        amount = item.get("amount")
        if not isinstance(amount, dict):
            raise ValueError("missing recipient benefit amount")
        for key in ("base", "promotion_bonus", "total_excluding_tax", "total_including_tax"):
            value = amount.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError("invalid recipient benefit amount")
            if value < 0 and (value != -1 or key == "promotion_bonus"):
                raise ValueError("invalid recipient benefit amount")


def valid_range(value, label, *, allow_zero=False):
    if not isinstance(value, dict):
        raise ValueError(f"{label}: missing range")
    minimum, maximum = value.get("min"), value.get("max")
    if any(isinstance(item, bool) or not isinstance(item, (int, float)) or
           not math.isfinite(item) for item in (minimum, maximum)) or (
        minimum < 0 or (minimum == 0 and not allow_zero) or maximum < minimum
    ):
        raise ValueError(f"{label}: invalid range")


def valid_ranged_product(raw):
    prices = raw.get("prices") or {}
    wholesale = prices.get("wholesale") or {}
    source = raw.get("source") or {}
    if not isinstance(wholesale, dict) or not isinstance(source, dict) or (
        wholesale.get("unit") != "USD" or wholesale.get("unit_type") != "CURRENCY"
        or source.get("unit") != "USD" or source.get("unit_type") != "CURRENCY"
    ):
        raise ValueError("ranged wholesale or source currency is not USD")
    valid_range(wholesale.get("amount"), "ranged wholesale cost")
    valid_range(source.get("amount"), "ranged source amount")
    money(wholesale.get("fee"), "ranged supplier fee", allow_zero=True)
    benefits = raw.get("benefits")
    if not isinstance(benefits, list) or not benefits:
        raise ValueError("missing ranged recipient benefits")
    for item in benefits:
        if not isinstance(item, dict) or item.get("type") not in BENEFIT_UNITS or (
            not isinstance(item.get("unit"), str) or not item["unit"]
        ) or (
            item.get("unit_type") != BENEFIT_UNITS[item["type"]]
        ):
            raise ValueError("unsupported ranged recipient benefit")
        amount = item.get("amount")
        if not isinstance(amount, dict):
            raise ValueError("missing ranged recipient benefit amount")
        for key in ("base", "total_excluding_tax", "total_including_tax"):
            part = amount.get(key)
            if isinstance(part, dict):
                valid_range(part, "ranged recipient benefit")
            elif part != -1:
                raise ValueError("invalid ranged recipient benefit amount")
        bonus = amount.get("promotion_bonus")
        if isinstance(bonus, dict):
            valid_range(bonus, "ranged recipient bonus", allow_zero=True)
        elif isinstance(bonus, bool) or not isinstance(bonus, (int, float)) or (
            not math.isfinite(bonus) or bonus < 0
        ):
            raise ValueError("invalid ranged recipient bonus")


def map_product(raw, fetched_at):
    if not isinstance(raw, dict):
        raise ValueError("product is not an object")
    product_id = raw.get("id")
    if isinstance(product_id, bool) or not isinstance(product_id, int) or product_id < 1:
        raise ValueError("invalid supplier product id")
    operator = raw.get("operator") or {}
    if not isinstance(operator, dict):
        raise ValueError("missing operator")
    carrier = OPERATORS.get(operator.get("name"))
    if carrier is None:
        return None, "operator outside Digicel/Natcom scope"
    country = operator.get("country")
    if not isinstance(country, dict) or country.get("iso_code") != "HTI":
        raise ValueError("target operator country is not Haiti")
    service = raw.get("service") or {}
    if not isinstance(service, dict) or service.get("id") != 1:
        return None, "not a mobile product"
    subservice = service.get("subservice") or {}
    if not isinstance(subservice, dict) or subservice.get("id") not in {11, 12, 13}:
        return None, "unsupported mobile subservice"
    if raw.get("required_credit_party_identifier_fields") != [["mobile_number"]] or any(
        raw.get(key) not in (None, []) for key in OTHER_REQUIRED
    ):
        return None, "requires unsupported transaction fields"

    if raw.get("type") == "RANGED_VALUE_RECHARGE":
        valid_ranged_product(raw)

        allowed = {"Digicel": 42439, "Natcom": 11213}

        if product_id != allowed.get(carrier) or subservice["id"] != 11:
            return None, "unsupported ranged airtime product"

        name = raw.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("missing ranged product name")

        benefits = raw["benefits"]

        if len(benefits) != 1 or (
            benefits[0].get("type") != "CREDITS"
            or benefits[0].get("unit") != "HTG"
            or benefits[0].get("unit_type") != "CURRENCY"
        ):
            raise ValueError("invalid ranged HTG airtime benefit")

        for key in ("base", "total_excluding_tax", "total_including_tax"):
            valid_range(benefits[0]["amount"].get(key), key)

        wholesale = raw["prices"]["wholesale"]
        retail = raw["prices"].get("retail")
        source = raw["source"]["amount"]

        if not isinstance(retail, dict) or (
            retail.get("unit") != "USD"
            or retail.get("unit_type") != "CURRENCY"
        ):
            raise ValueError("ranged retail currency is not USD")

        valid_range(retail.get("amount"), "ranged retail price")

        digest = hashlib.sha256(
            json.dumps(raw, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()

        return {
            "supplier_product_id": str(product_id),
            "carrier": carrier,
            "product_type": "airtime",
            "product_name": name.strip(),
            "fulfillment_mode": "ranged_source_amount",
            "source_min_usd": str(source["min"]),
            "source_max_usd": str(source["max"]),
            "wholesale_min_usd": money(
                wholesale["amount"]["min"], "wholesale minimum"
            ),
            "wholesale_max_usd": money(
                wholesale["amount"]["max"], "wholesale maximum"
            ),
            "retail_min_usd": money(
                retail["amount"]["min"], "retail minimum"
            ),
            "retail_max_usd": money(
                retail["amount"]["max"], "retail maximum"
            ),
            "supplier_fee_usd": money(
                wholesale["fee"], "supplier fee", allow_zero=True
            ),
            "recipient_benefits": benefits,
            "source_fetched_at": fetched_at,
            "verification_reference": f"dtone:production:sha256:{digest}",
        }, None
    if raw.get("type") != "FIXED_VALUE_RECHARGE":
        return None, "unsupported DT One product type"

    name = raw.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("missing product name")
    benefits = raw.get("benefits")
    valid_benefits(benefits)
    benefit_types = {item["type"] for item in benefits}
    if subservice["id"] == 11 and benefit_types != {"CREDITS"}:
        return None, "airtime benefit mismatch"
    if subservice["id"] in {12, 13} and "DATA" not in benefit_types:
        return None, "data or bundle benefit mismatch"
    product_type = "airtime" if subservice["id"] == 11 else "data"

    prices = raw.get("prices") or {}
    wholesale = prices.get("wholesale") or {}
    retail = prices.get("retail")
    source = raw.get("source") or {}
    if not isinstance(wholesale, dict) or not isinstance(source, dict) or (
        wholesale.get("unit") != "USD" or wholesale.get("unit_type") != "CURRENCY"
        or source.get("unit") != "USD" or source.get("unit_type") != "CURRENCY"
    ):
        raise ValueError("wholesale or source currency is not USD")
    if isinstance(source.get("amount"), bool) or not isinstance(source.get("amount"), (int, float)) or (
        not math.isfinite(source["amount"]) or source["amount"] <= 0
    ):
        raise ValueError("invalid fixed source amount")
    cost = money(wholesale.get("amount"), "wholesale cost")
    fee = money(wholesale.get("fee"), "supplier fee", allow_zero=True)
    retail_amount = None
    if retail is not None:
        if not isinstance(retail, dict) or retail.get("unit") != "USD" or retail.get("unit_type") != "CURRENCY":
            raise ValueError("retail currency is not USD")
        retail_amount = money(retail.get("amount"), "retail price")
    digest = hashlib.sha256(json.dumps(raw, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return {
        "supplier_product_id": str(product_id), "carrier": carrier,
        "product_type": product_type, "product_name": name.strip(),
        "supplier_cost_usd": cost, "supplier_fee_usd": fee,
        "supplier_retail_usd": retail_amount, "recipient_benefits": benefits,
        "source_fetched_at": fetched_at,
        "verification_reference": f"dtone:production:sha256:{digest}",
    }, None


def retrieve_catalog(base_url, username, password, fetch=urlopen):
    credentials = base64.b64encode(f"{username}:{password}".encode()).decode()
    all_products = []
    expected_total = None
    seen = set()
    for page in range(1, MAX_PAGES + 1):
        query = urlencode({
            "country_iso_code": "HTI", "service_id": 1,
            "sort": "id", "page": page, "per_page": PAGE_SIZE,
        })
        request = Request(f"{base_url}/products?{query}", headers={
            "Authorization": f"Basic {credentials}", "Accept": "application/json",
        }, method="GET")
        with fetch(request, timeout=20) as response:
            if response.status != 200:
                raise ValueError(f"catalog HTTP {response.status}")
            total = response.headers.get("x-total")
            if total is not None:
                if not total.isdigit() or (expected_total is not None and int(total) != expected_total):
                    raise ValueError("invalid or changing catalog total")
                expected_total = int(total)
            rows = json.load(response)
        if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
            raise ValueError("invalid catalog page")
        for row in rows:
            product_id = row.get("id") if isinstance(row, dict) else None
            if product_id in seen:
                raise ValueError("duplicate supplier product id across pages")
            seen.add(product_id)
        all_products.extend(rows)
        if len(rows) < PAGE_SIZE:
            if expected_total is not None and len(all_products) != expected_total:
                raise ValueError("short page disagrees with catalog total")
            return all_products
    raise ValueError("catalog exceeded pagination limit")


def plan_import(products, fetched_at):
    supported, unsupported, invalid = [], [], []
    counts = {"Digicel": 0, "Natcom": 0}
    for raw in products:
        product_id = raw.get("id") if isinstance(raw, dict) else None
        operator = raw.get("operator") if isinstance(raw, dict) else None
        if isinstance(operator, dict) and operator.get("name") in OPERATORS:
            counts[OPERATORS[operator["name"]]] += 1
        try:
            mapped, reason = map_product(raw, fetched_at)
            if mapped is not None:
                supported.append(mapped)
            else:
                unsupported.append({"id": product_id, "reason": reason})
        except (ValueError, TypeError, AttributeError) as error:
            invalid.append({"id": product_id, "reason": str(error)})
    return supported, unsupported, invalid, counts


def import_sql(rows):
    payload = json.dumps(rows, separators=(",", ":")).encode().hex()
    return f"""BEGIN;
DO $$ BEGIN
  IF current_database() = 'boulio_sandbox' THEN
    RAISE EXCEPTION 'PRODUCTION_CATALOG_IMPORT_BLOCKED';
  END IF;
END $$;
CREATE TEMP TABLE catalog_stage ON COMMIT DROP AS
SELECT * FROM jsonb_to_recordset(convert_from(decode('{payload}','hex'),'UTF8')::jsonb)
AS x(supplier_product_id text, carrier text, product_type text,
     product_name text, supplier_cost_usd numeric, supplier_fee_usd numeric,
     supplier_retail_usd numeric, recipient_benefits jsonb,
     source_fetched_at timestamptz, verification_reference text);
INSERT INTO public.commercial_supplier_products AS p
 (supplier,supplier_environment,supplier_product_id,country_code,carrier,
  product_type,product_name,supplier_cost_usd,supplier_fee_usd,
  supplier_retail_usd,recipient_benefits,active,source_fetched_at,
  fulfillment_mode,verified_at,verification_reference)
SELECT 'dtone','production',supplier_product_id,'HTI',carrier,product_type,
  product_name,supplier_cost_usd,supplier_fee_usd,supplier_retail_usd,
  recipient_benefits,false,source_fetched_at,'fixed',NULL,NULL
FROM catalog_stage
ON CONFLICT (supplier,supplier_environment,supplier_product_id)
DO UPDATE SET carrier=EXCLUDED.carrier,product_type=EXCLUDED.product_type,
  product_name=EXCLUDED.product_name,supplier_cost_usd=EXCLUDED.supplier_cost_usd,
  supplier_fee_usd=EXCLUDED.supplier_fee_usd,
  supplier_retail_usd=EXCLUDED.supplier_retail_usd,
  recipient_benefits=EXCLUDED.recipient_benefits,active=false,
  source_fetched_at=EXCLUDED.source_fetched_at,fulfillment_mode='fixed',
  verified_at=NULL,verification_reference=NULL
WHERE (p.carrier,p.product_type,p.product_name,p.supplier_cost_usd,
       p.supplier_fee_usd,p.supplier_retail_usd,p.recipient_benefits,
       p.active,p.fulfillment_mode)
  IS DISTINCT FROM
      (EXCLUDED.carrier,EXCLUDED.product_type,EXCLUDED.product_name,
       EXCLUDED.supplier_cost_usd,EXCLUDED.supplier_fee_usd,
       EXCLUDED.supplier_retail_usd,EXCLUDED.recipient_benefits,
       false,'fixed');
UPDATE public.commercial_supplier_products AS p
SET verified_at=s.source_fetched_at,
    verification_reference=s.verification_reference
FROM catalog_stage AS s
WHERE p.supplier='dtone' AND p.supplier_environment='production'
  AND p.supplier_product_id=s.supplier_product_id
  AND p.active=false
  AND p.fulfillment_mode='fixed'
  AND (p.verification_reference IS DISTINCT FROM s.verification_reference
       OR p.verified_at IS NULL);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.commercial_supplier_products AS p
             JOIN catalog_stage AS s USING (supplier_product_id)
             WHERE p.supplier='dtone' AND p.supplier_environment='production'
               AND (p.active OR p.verified_at IS NULL
                    OR p.verification_reference IS DISTINCT FROM s.verification_reference))
  THEN RAISE EXCEPTION 'CATALOG_IMPORT_VERIFICATION_FAILED'; END IF;
END $$;
COMMIT;
"""



def ranged_import_sql(rows):
    expected = {("Digicel", "42439"), ("Natcom", "11213")}
    identities = {
        (row["carrier"], row["supplier_product_id"])
        for row in rows
    }

    if len(rows) != 2 or identities != expected or any(
        row.get("fulfillment_mode") != "ranged_source_amount"
        for row in rows
    ):
        raise ValueError("Invalid ranged-only import selection")

    payload = json.dumps(rows, separators=(",", ":")).encode().hex()

    return f"""BEGIN;

DO $$ BEGIN
    IF current_database() = 'boulio_sandbox' THEN
        RAISE EXCEPTION 'PRODUCTION_CATALOG_IMPORT_BLOCKED';
    END IF;
END $$;

CREATE TEMP TABLE ranged_catalog_stage ON COMMIT DROP AS
SELECT *
FROM jsonb_to_recordset(
    convert_from(decode('{payload}', 'hex'), 'UTF8')::jsonb
) AS x(
    supplier_product_id text,
    carrier text,
    product_name text,
    source_min_usd numeric,
    source_max_usd numeric,
    wholesale_min_usd numeric,
    wholesale_max_usd numeric,
    retail_min_usd numeric,
    retail_max_usd numeric,
    supplier_fee_usd numeric,
    recipient_benefits jsonb,
    source_fetched_at timestamptz,
    verification_reference text
);

INSERT INTO public.commercial_supplier_ranged_products AS p (
    supplier,
    supplier_environment,
    supplier_product_id,
    country_code,
    carrier,
    product_name,
    source_min_usd,
    source_max_usd,
    wholesale_min_usd,
    wholesale_max_usd,
    retail_min_usd,
    retail_max_usd,
    supplier_fee_usd,
    recipient_benefits,
    active,
    source_fetched_at,
    verified_at,
    verification_reference
)
SELECT
    'dtone',
    'production',
    supplier_product_id,
    'HTI',
    carrier,
    product_name,
    source_min_usd,
    source_max_usd,
    wholesale_min_usd,
    wholesale_max_usd,
    retail_min_usd,
    retail_max_usd,
    supplier_fee_usd,
    recipient_benefits,
    false,
    source_fetched_at,
    source_fetched_at,
    verification_reference
FROM ranged_catalog_stage
ON CONFLICT (
    supplier,
    supplier_environment,
    supplier_product_id
)
DO UPDATE SET
    carrier = EXCLUDED.carrier,
    product_name = EXCLUDED.product_name,
    source_min_usd = EXCLUDED.source_min_usd,
    source_max_usd = EXCLUDED.source_max_usd,
    wholesale_min_usd = EXCLUDED.wholesale_min_usd,
    wholesale_max_usd = EXCLUDED.wholesale_max_usd,
    retail_min_usd = EXCLUDED.retail_min_usd,
    retail_max_usd = EXCLUDED.retail_max_usd,
    supplier_fee_usd = EXCLUDED.supplier_fee_usd,
    recipient_benefits = EXCLUDED.recipient_benefits,
    active = false,
    source_fetched_at = EXCLUDED.source_fetched_at,
    verified_at = EXCLUDED.verified_at,
    verification_reference = EXCLUDED.verification_reference,
    updated_at = now()
WHERE EXCLUDED.source_fetched_at >= p.source_fetched_at;

DO $$ BEGIN
    IF (
        SELECT count(*)
        FROM public.commercial_supplier_ranged_products AS p
        JOIN ranged_catalog_stage AS s USING (supplier_product_id)
        WHERE p.supplier = 'dtone'
          AND p.supplier_environment = 'production'
          AND p.active = false
          AND p.verification_reference = s.verification_reference
          AND p.source_fetched_at = s.source_fetched_at
    ) <> 2 THEN
        RAISE EXCEPTION 'RANGED_CATALOG_IMPORT_VERIFICATION_FAILED';
    END IF;
END $$;

COMMIT;
"""


def deployment_config():
    deploy = Path(__file__).resolve().parents[1] / "deploy" / "self-hosted"
    env_file = deploy / ".env"
    if not env_file.is_file():
        raise SystemExit("VPS deployment .env unavailable")
    base_command = ["docker", "compose", "--env-file", str(env_file),
                    "-f", str(deploy / "docker-compose.yml")]
    result = subprocess.run(base_command + ["config", "--format", "json"],
                            text=True, capture_output=True, cwd=deploy, check=False)
    if result.returncode:
        raise SystemExit("Cannot read VPS Compose configuration")
    config = json.loads(result.stdout)
    functions_env = config["services"]["functions"]["environment"]
    database_env = config["services"]["db"]["environment"]
    return deploy, base_command, functions_env, database_env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write inactive verified rows after dry-run review")
    parser.add_argument(
        "--ranged-only",
        action="store_true",
        help="import only inactive ranged airtime products",
    )
    parser.add_argument("--expected-digicel", type=int, default=36)
    parser.add_argument("--expected-natcom", type=int, default=35)
    args = parser.parse_args()
    deploy, base_command, configured, database = deployment_config()
    if configured.get("DTONE_API_BASE_URL", "").rstrip("/") != PRODUCTION_BASE or (
        configured.get("DTONE_TRANSACTIONS_PATH") != "/sync/transactions"
        or configured.get("DTONE_TRANSACTION_LOOKUP_PATH") != "/transactions"
    ):
        raise SystemExit("Production DT One configuration mismatch")
    username, password = configured.get("DTONE_API_USERNAME"), configured.get("DTONE_API_PASSWORD")
    if not username or not password:
        raise SystemExit("Production DT One credentials unavailable")
    fetched_at = datetime.now(timezone.utc).isoformat()
    products = retrieve_catalog(PRODUCTION_BASE, username, password)
    supported, unsupported, invalid, counts = plan_import(products, fetched_at)
    ranged = [
        row for row in supported
        if row.get("fulfillment_mode") == "ranged_source_amount"
    ]
    fixed = [
        row for row in supported
        if row.get("fulfillment_mode") != "ranged_source_amount"
    ]
    selected = ranged if args.ranged_only else fixed

    report = {
        "retrieved": len(products), "target_counts": counts,
        "fixed_supported": len(fixed),
        "ranged_supported": len(ranged),
        "mode": "ranged-only" if args.ranged_only else "fixed-only",
        "supported_inactive": len(selected), "unsupported": unsupported,
        "invalid": invalid, "applied": False,
    }
    print(json.dumps(report, indent=2))
    if invalid or counts != {"Digicel": args.expected_digicel, "Natcom": args.expected_natcom}:
        raise SystemExit("Catalog validation failed; no import applied")
    if args.ranged_only:
        if len(ranged) != 2 or {
            (row["carrier"], row["supplier_product_id"])
            for row in ranged
        } != {("Digicel", "42439"), ("Natcom", "11213")}:
            raise SystemExit("Expected ranged products missing; no import applied")

    if not args.apply:
        return

    if not selected:
        raise SystemExit("No supported products; no import applied")

    sql = ranged_import_sql(selected) if args.ranged_only else import_sql(selected)
    command = base_command + ["exec", "-T",
               "db", "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres",
               "-d", database.get("POSTGRES_DB", "postgres")]
    result = subprocess.run(command, input=sql, text=True,
                            capture_output=True, cwd=deploy, check=False)
    if result.returncode:
        raise SystemExit(f"Catalog database import failed: {result.stderr[-500:]}")
    print(json.dumps({"applied_inactive_verified": len(selected)}))


if __name__ == "__main__":
    main()
