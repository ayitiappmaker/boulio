#!/usr/bin/env python3
"""Probe the self-hosted Edge Functions without sending a payment or top-up."""

from __future__ import annotations

import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
ENV_FILE = ROOT / ".env"
FUNCTIONS = (
    "create-payment",
    "stripe-webhook",
    "fulfill-topup",
    "admin-fulfillment-action",
    "kontak-lottery-results",
    "commercial-registration",
    "commercial-execute-sale",
    "commercial-reconcile-sale",
)
KONTAK_ENV = {
    "BOULIO_KONTAK_RESULTS_ENABLED",
    "BOULIO_KONTAK_AUTHORIZED_STATES",
    "KONTAK_RESULTS_BASE_URL",
    "BOULIO_RESULTS_API_KEY",
}
SECRET_NAMES = (
    "ANON_KEY",
    "SERVICE_ROLE_KEY",
    "POSTGRES_PASSWORD",
    "JWT_SECRET",
    "FULFILLMENT_ADMIN_SECRET",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "DTONE_API_USERNAME",
    "DTONE_API_PASSWORD",
)
FORBIDDEN_ENV = {
    "create-payment": (
        "STRIPE_WEBHOOK_SECRET",
        "FULFILLMENT_ADMIN_SECRET",
        "FULFILLMENT_ADMIN_EMAILS",
        "FULFILLMENT_ADMIN_USER_IDS",
        "DTONE_API_BASE_URL",
        "DTONE_API_USERNAME",
        "DTONE_API_PASSWORD",
        "DTONE_TRANSACTIONS_PATH",
        "DTONE_TRANSACTION_LOOKUP_PATH",
    ),
    "stripe-webhook": (
        "CHECKOUT_SUCCESS_URL",
        "CHECKOUT_CANCEL_URL",
        "FULFILLMENT_ADMIN_EMAILS",
        "FULFILLMENT_ADMIN_USER_IDS",
        "DTONE_API_BASE_URL",
        "DTONE_API_USERNAME",
        "DTONE_API_PASSWORD",
        "DTONE_TRANSACTIONS_PATH",
        "DTONE_TRANSACTION_LOOKUP_PATH",
    ),
    "fulfill-topup": (
        "STRIPE_SECRET_KEY",
        "STRIPE_WEBHOOK_SECRET",
        "STRIPE_EXPECTED_LIVEMODE",
        "CHECKOUT_SUCCESS_URL",
        "CHECKOUT_CANCEL_URL",
        "FULFILLMENT_ADMIN_EMAILS",
        "FULFILLMENT_ADMIN_USER_IDS",
    ),
    "admin-fulfillment-action": (
        "STRIPE_WEBHOOK_SECRET",
        "STRIPE_EXPECTED_LIVEMODE",
        "CHECKOUT_SUCCESS_URL",
        "CHECKOUT_CANCEL_URL",
        "DTONE_API_BASE_URL",
        "DTONE_API_USERNAME",
        "DTONE_API_PASSWORD",
        "DTONE_TRANSACTIONS_PATH",
        "DTONE_TRANSACTION_LOOKUP_PATH",
    ),
}
SHARED_FORBIDDEN = ("JWT_SECRET", "SUPABASE_DB_URL", "POSTGRES_PASSWORD")


def fail(message: str) -> None:
    raise SystemExit(message)


def load_env() -> dict[str, str]:
    if not ENV_FILE.exists():
        fail(f"Missing {ENV_FILE}")
    values: dict[str, str] = {}
    for raw_line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        name, separator, value = line.partition("=")
        if not separator:
            fail("Malformed .env line")
        if "\x00" in value or "\n" in value or "\r" in value:
            fail(f"{name} contains an unsupported control character")
        values[name] = value
    return values


def parse_allowlist(source: str) -> dict[str, set[str]]:
    match = re.search(
        r"const FUNCTION_ENV_ALLOWLIST: Record<string, readonly string\[\]> = \{(?P<body>.*?)\n\}",
        source,
        re.S,
    )
    if not match:
        fail("FUNCTION_ENV_ALLOWLIST was not found")
    common_match = re.search(r"const COMMON_FUNCTION_ENV = \[(.*?)\]", source, re.S)
    if not common_match:
        fail("COMMON_FUNCTION_ENV was not found")
    common_names = set(re.findall(r"'([^']+)'", common_match.group(1)))
    allowlist: dict[str, set[str]] = {}
    for name, block in re.findall(r"'([^']+)': \[(.*?)\],", match.group("body"), re.S):
        names = set(re.findall(r"'([^']+)'", block))
        if "...COMMON_FUNCTION_ENV" in block:
            names.update(common_names)
        allowlist[name] = names
    return allowlist


def check_static_configuration() -> None:
    router = (ROOT / "functions" / "main" / "index.ts").read_text(encoding="utf-8")
    if "jsr:@panva/jose@6.3.0" not in router:
        fail("Edge Runtime router is not pinned to jsr:@panva/jose@6.3.0")
    allowlist = parse_allowlist(router)
    if set(allowlist) != set(FUNCTIONS):
        fail("Function environment allowlist does not match the deployed functions")
    if allowlist["kontak-lottery-results"] != KONTAK_ENV:
        fail("kontak-lottery-results must receive only its restricted integration settings")
    for name, forbidden in FORBIDDEN_ENV.items():
        present = allowlist[name]
        leaked = [item for item in (*forbidden, *SHARED_FORBIDDEN) if item in present]
        if leaked:
            fail(f"{name} allowlist includes isolated secrets: {', '.join(leaked)}")
        if "SUPABASE_URL" not in present or "SUPABASE_SERVICE_ROLE_KEY" not in present:
            fail(f"{name} allowlist is missing its Supabase connection")
    for name in ("fulfill-topup", "admin-fulfillment-action"):
        if "BOULIO_AUTO_FULFILLMENT" not in allowlist[name]:
            fail(f"{name} allowlist does not receive BOULIO_AUTO_FULFILLMENT")
    for name in ("BOULIO_AUTO_FULFILLMENT_MODE", "BOULIO_AUTO_RECONCILE_MODE", "BOULIO_AUTOMATION_GENERAL_CUTOFF"):
        if name not in allowlist["fulfill-topup"]:
            fail(f"fulfill-topup allowlist does not receive {name}")
    if "BOULIO_AUTO_FULFILLMENT" in allowlist["stripe-webhook"]:
        fail("stripe-webhook must not receive BOULIO_AUTO_FULFILLMENT; intents enqueue in confirm RPC")
    if "FULFILLMENT_ADMIN_SECRET" in allowlist["stripe-webhook"]:
        fail("stripe-webhook must not dispatch fulfillment with the admin secret")
    if "DTONE_API_PASSWORD" in allowlist["stripe-webhook"] or "DTONE_API_USERNAME" in allowlist["stripe-webhook"]:
        fail("stripe-webhook allowlist includes DT One credentials")
    # Phase 02H.6A refund reconciliation needs read-only Stripe lookups in these workers.
    for name in ("stripe-webhook", "admin-fulfillment-action"):
        if "STRIPE_SECRET_KEY" not in allowlist[name]:
            fail(f"{name} allowlist is missing STRIPE_SECRET_KEY for read-only refund verification")
    if "STRIPE_SECRET_KEY" not in allowlist["create-payment"]:
        fail("create-payment allowlist is missing STRIPE_SECRET_KEY")
    if "STRIPE_SECRET_KEY" in allowlist["fulfill-topup"]:
        fail("fulfill-topup allowlist must not receive STRIPE_SECRET_KEY")
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    if "STRIPE_SECRET_KEY: ${STRIPE_SECRET_KEY:-}" not in compose:
        fail("Compose does not supply STRIPE_SECRET_KEY to Edge Runtime")
    if "BOULIO_AUTO_FULFILLMENT: ${BOULIO_AUTO_FULFILLMENT:-disabled}" not in compose:
        fail("Compose does not default BOULIO_AUTO_FULFILLMENT to disabled")
    if "BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS: ${BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS:-}" not in compose:
        fail("Compose does not supply BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS")
    if "BOULIO_AUTO_RECONCILE: ${BOULIO_AUTO_RECONCILE:-disabled}" not in compose:
        fail("Compose does not default BOULIO_AUTO_RECONCILE to disabled")
    if "BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS: ${BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS:-}" not in compose:
        fail("Compose does not supply BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS")
    for name in ("BOULIO_AUTO_FULFILLMENT_MODE", "BOULIO_AUTO_RECONCILE_MODE", "BOULIO_AUTOMATION_GENERAL_CUTOFF"):
        if f"{name}: ${{{name}:-" not in compose:
            fail(f"Compose does not supply {name}")
    for name in FUNCTIONS:
        mount = f"../../supabase/functions/{name}:/home/deno/functions/{name}:ro"
        if mount not in compose:
            fail(f"Compose does not mount the existing {name} source")
        if (ROOT / "functions" / name / "index.ts").exists():
            fail(f"Duplicate function implementation found for {name}")
        if not (REPO / "supabase" / "functions" / name / "index.ts").is_file():
            fail(f"Existing function source is missing for {name}")
    print("Static function mounts and secret allowlist: PASS")


class Gateway:
    def __init__(self, env: dict[str, str]) -> None:
        port = env.get("GATEWAY_PORT", "")
        if not port.isdigit():
            fail("GATEWAY_PORT must be numeric")
        self.base = f"http://127.0.0.1:{port}"
        self.env = env
        self.anon = env.get("ANON_KEY", "")
        self.service = env.get("SERVICE_ROLE_KEY", "")
        if not self.anon or not self.service:
            fail("ANON_KEY and SERVICE_ROLE_KEY are required")

    def request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
        timeout: int = 30,
    ) -> tuple[int, dict[str, str], str]:
        request = urllib.request.Request(self.base + path, data=body, method=method)
        for name, value in (headers or {}).items():
            request.add_header(name, value)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                payload = response.read().decode("utf-8", errors="replace")
                return response.status, {key.lower(): value for key, value in response.headers.items()}, payload
        except urllib.error.HTTPError as error:
            payload = error.read().decode("utf-8", errors="replace")
            return error.code, {key.lower(): value for key, value in error.headers.items()}, payload
        except urllib.error.URLError as error:
            fail(f"Gateway request failed for {method} {path}: {error.reason}")

    def function_headers(self, token: str | None = None, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "apikey": self.anon,
            "content-type": "application/json",
        }
        if token:
            headers["authorization"] = f"Bearer {token}"
        if extra:
            headers.update(extra)
        return headers

    def service_headers(self) -> dict[str, str]:
        return {
            "apikey": self.service,
            "authorization": f"Bearer {self.service}",
            "content-type": "application/json",
        }


def code_of(payload: str) -> str:
    try:
        value = json.loads(payload).get("code")
    except json.JSONDecodeError:
        return ""
    return value if isinstance(value, str) else ""


def assert_result(
    label: str,
    status: int,
    payload: str,
    expected_status: int,
    expected_code: str,
    secrets: list[str],
) -> dict:
    if status != expected_status or code_of(payload) != expected_code:
        fail(f"{label}: expected HTTP {expected_status} {expected_code}, got HTTP {status} {code_of(payload) or 'no-code'}")
    assert_no_secrets(label, payload, secrets)
    print(f"{label}: PASS")
    try:
        parsed = json.loads(payload)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def assert_no_secrets(label: str, payload: str, secrets: list[str]) -> None:
    for secret in secrets:
        if secret and secret in payload:
            fail(f"{label}: response contains a configured secret")


def assert_worker(label: str, headers: dict[str, str]) -> None:
    if not headers.get("x-deno-execution-id"):
        fail(f"{label}: function worker did not start")


def secret_values(env: dict[str, str]) -> list[str]:
    values = []
    for name in SECRET_NAMES:
        value = env.get(name, "")
        if len(value) >= 8:
            values.append(value)
    return values


def stripe_key_would_call_stripe(env: dict[str, str]) -> bool:
    key = env.get("STRIPE_SECRET_KEY", "")
    expected_live = env.get("STRIPE_EXPECTED_LIVEMODE", "false").lower() == "true"
    if expected_live:
        return key.startswith("sk_live_") or key.startswith("rk_live_")
    return key.startswith("sk_test_") or key.startswith("rk_test_")


def check_runtime(gateway: Gateway, secrets: list[str]) -> None:
    status, _, payload = gateway.request("GET", "/healthz")
    if status != 200 or payload.strip() != "ok":
        fail("Gateway health check failed")

    status, headers, payload = gateway.request(
        "OPTIONS",
        "/functions/v1/create-payment",
        headers=gateway.function_headers(),
    )
    if status != 200:
        fail(f"create-payment preflight: expected HTTP 200, got HTTP {status}")
    assert_worker("create-payment preflight", headers)
    print("create-payment preflight: PASS")

    status, headers, payload = gateway.request(
        "POST",
        "/functions/v1/create-payment",
        body=b"{}",
        headers=gateway.function_headers(),
    )
    parsed = assert_result("create-payment without credentials", status, payload, 200, "PAYMENT_NOT_ENABLED", secrets)
    assert_worker("create-payment without credentials", headers)
    if parsed.get("checkout_url") or parsed.get("session_id"):
        fail("create-payment returned a checkout session without an enabled payment call")

    if stripe_key_would_call_stripe(gateway.env):
        print("create-payment credentialed checkout: SKIPPED")
    else:
        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/create-payment",
            body=json.dumps(
                {"target_type": "topup_order", "target_id": "00000000-0000-0000-0000-000000000000"}
            ).encode(),
            headers=gateway.function_headers(),
        )
        parsed = assert_result(
            "create-payment application payload",
            status,
            payload,
            200,
            "PAYMENT_NOT_ENABLED",
            secrets,
        )
        assert_worker("create-payment application payload", headers)
        if parsed.get("checkout_url"):
            fail("create-payment returned a checkout URL")

    webhook_secret = gateway.env.get("STRIPE_WEBHOOK_SECRET", "")
    webhook_body = b'{"id":"evt_probe","type":"checkout.session.completed","livemode":false}'
    if webhook_secret:
        # Current timestamp + deliberately wrong v1 so signature verification fails
        # after the timestamp window check (not SIGNATURE_TIMESTAMP_INVALID).
        now_unix = int(time.time())
        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/stripe-webhook",
            body=webhook_body,
            headers={
                "content-type": "application/json",
                "stripe-signature": f"t={now_unix},v1=00",
            },
        )
        assert_result("stripe-webhook invalid signature", status, payload, 400, "INVALID_SIGNATURE", secrets)
        assert_worker("stripe-webhook invalid signature", headers)

        # Expired Stripe timestamp must be rejected before HMAC comparison.
        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/stripe-webhook",
            body=webhook_body,
            headers={
                "content-type": "application/json",
                "stripe-signature": "t=1,v1=00",
            },
        )
        assert_result(
            "stripe-webhook expired signature timestamp",
            status,
            payload,
            400,
            "SIGNATURE_TIMESTAMP_INVALID",
            secrets,
        )
        assert_worker("stripe-webhook expired signature timestamp", headers)
    else:
        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/stripe-webhook",
            body=b"not-json",
            headers={"content-type": "application/json", "stripe-signature": f"t={int(time.time())},v1=00"},
        )
        assert_result("stripe-webhook missing secret", status, payload, 500, "WEBHOOK_NOT_CONFIGURED", secrets)
        assert_worker("stripe-webhook missing secret", headers)

    status, headers, payload = gateway.request("POST", "/functions/v1/fulfill-topup", body=b"{}")
    assert_result("fulfill-topup missing authorization", status, payload, 401, "UNAUTHORIZED_NO_AUTH_HEADER", secrets)
    assert_worker("fulfill-topup missing authorization", headers)

    status, headers, payload = gateway.request(
        "POST",
        "/functions/v1/fulfill-topup",
        body=b"{}",
        headers=gateway.function_headers("probe-token"),
    )
    assert_result("fulfill-topup invalid payload", status, payload, 400, "INVALID_REQUEST", secrets)
    assert_worker("fulfill-topup invalid payload", headers)

    status, headers, payload = gateway.request(
        "POST",
        "/functions/v1/fulfill-topup",
        body=json.dumps(
            {
                "target_type": "topup_order",
                "target_id": "00000000-0000-0000-0000-000000000000",
                "mode": "dry_run",
            }
        ).encode(),
        headers=gateway.function_headers("probe-token", {"x-fulfillment-admin-secret": "probe-secret"}),
    )
    assert_result("fulfill-topup rejected admin secret", status, payload, 403, "UNAUTHORIZED_ADMIN_SECRET_INVALID", secrets)
    assert_worker("fulfill-topup rejected admin secret", headers)

    admin_secret = gateway.env.get("FULFILLMENT_ADMIN_SECRET", "")
    if not admin_secret:
        fail("FULFILLMENT_ADMIN_SECRET is required for the non-transactional order probe")
    status, headers, payload = gateway.request(
        "POST",
        "/functions/v1/fulfill-topup",
        body=json.dumps(
            {
                "target_type": "topup_order",
                "target_id": "00000000-0000-0000-0000-000000000000",
                "mode": "dry_run",
            }
        ).encode(),
        headers=gateway.function_headers("probe-token", {"x-fulfillment-admin-secret": admin_secret}),
    )
    parsed = assert_result("fulfill-topup missing order", status, payload, 404, "ORDER_NOT_FOUND", secrets)
    assert_worker("fulfill-topup missing order", headers)
    if parsed.get("dry_run") is True and parsed.get("ok") is True:
        fail("fulfill-topup dry run succeeded for a missing order")

    configured = bool(gateway.env.get("FULFILLMENT_ADMIN_EMAILS", "").strip() or gateway.env.get("FULFILLMENT_ADMIN_USER_IDS", "").strip())
    status, headers, payload = gateway.request(
        "POST",
        "/functions/v1/admin-fulfillment-action",
        body=b"{}",
        headers=gateway.function_headers(),
    )
    if configured:
        assert_result("admin-fulfillment-action missing authorization", status, payload, 401, "ADMIN_ACCESS_DENIED", secrets)
    else:
        assert_result(
            "admin-fulfillment-action not configured",
            status,
            payload,
            500,
            "ADMIN_FULFILLMENT_NOT_CONFIGURED",
            secrets,
        )
    assert_worker("admin-fulfillment-action", headers)

    status, _, payload = gateway.request(
        "POST",
        "/functions/v1/not-a-boulio-function",
        body=b"{}",
        headers=gateway.function_headers(),
    )
    assert_result("unknown function", status, payload, 404, "NOT_FOUND", secrets)


def first_allowlist_email(env: dict[str, str]) -> str:
    emails = [item.strip() for item in env.get("FULFILLMENT_ADMIN_EMAILS", "").split(",") if item.strip()]
    if not emails:
        fail("Isolated auth probe requires FULFILLMENT_ADMIN_EMAILS")
    return emails[0]


def isolated_markers(env: dict[str, str]) -> None:
    public_url = env.get("SUPABASE_PUBLIC_URL", "")
    if not public_url.startswith(("http://127.0.0.1", "http://localhost")):
        fail("Refusing isolated auth probe unless SUPABASE_PUBLIC_URL is loopback")
    if env.get("ENABLE_EMAIL_AUTOCONFIRM", "").lower() != "true":
        fail("Refusing isolated auth probe unless ENABLE_EMAIL_AUTOCONFIRM=true")
    if env.get("SMTP_HOST", "") != "127.0.0.1":
        fail("Refusing isolated auth probe unless SMTP_HOST=127.0.0.1")


def signup(gateway: Gateway, email: str, password: str) -> tuple[str, str]:
    status, _, payload = gateway.request(
        "POST",
        "/auth/v1/signup",
        body=json.dumps({"email": email, "password": password}).encode(),
        headers={"apikey": gateway.anon, "content-type": "application/json"},
    )
    if status != 200:
        fail(f"Isolated signup failed with HTTP {status}")
    try:
        parsed = json.loads(payload)
    except json.JSONDecodeError:
        fail("Isolated signup returned an unreadable response")
    token = parsed.get("access_token")
    user = parsed.get("user") if isinstance(parsed.get("user"), dict) else {}
    user_id = user.get("id")
    if not isinstance(token, str) or not isinstance(user_id, str):
        fail("Isolated signup did not return a session")
    return user_id, token


def delete_user(gateway: Gateway, user_id: str) -> None:
    gateway.request(
        "DELETE",
        f"/auth/v1/admin/users/{urllib.parse.quote(user_id)}",
        headers=gateway.service_headers(),
    )


def check_isolated_auth(gateway: Gateway, configured_secrets: list[str]) -> None:
    isolated_markers(gateway.env)
    admin_email = first_allowlist_email(gateway.env)
    denied_email = "phase02d-denied@example.com"
    if denied_email in {item.strip().lower() for item in gateway.env.get("FULFILLMENT_ADMIN_EMAILS", "").split(",")}:
        fail("Isolated denied probe address is present in the admin allowlist")
    created: list[str] = []
    product_id = ""
    order_id = ""
    original_provider = None
    original_product_id = None
    try:
        admin_id, admin_token = signup(gateway, admin_email, secrets.token_urlsafe(24))
        created.append(admin_id)
        denied_id, denied_token = signup(gateway, denied_email, secrets.token_urlsafe(24))
        created.append(denied_id)

        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/admin-fulfillment-action",
            body=b'{"action":"list"}',
            headers=gateway.function_headers(denied_token),
        )
        assert_result("admin authorization denied", status, payload, 403, "ADMIN_ACCESS_DENIED", configured_secrets)
        assert_worker("admin authorization denied", headers)

        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/admin-fulfillment-action",
            body=b"{}",
            headers=gateway.function_headers(admin_token),
        )
        assert_result("admin invalid payload", status, payload, 400, "INVALID_REQUEST", configured_secrets)
        assert_worker("admin invalid payload", headers)

        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/admin-fulfillment-action",
            body=b'{"action":"list"}',
            headers=gateway.function_headers(admin_token),
        )
        parsed = assert_result("admin order list", status, payload, 200, "", configured_secrets)
        if parsed.get("ok") is not True or parsed.get("action") != "list" or not isinstance(parsed.get("orders"), list):
            fail("admin order list did not return orders")
        assert_worker("admin order list", headers)
        print("admin authentication and database read: PASS")

        product_status, _, product_payload = gateway.request(
            "GET",
            "/rest/v1/topup_products?select=id,external_provider,external_product_id&name=eq."
            + urllib.parse.quote("Digicel Airtime $5")
            + "&limit=1",
            headers=gateway.service_headers(),
        )
        if product_status != 200:
            fail(f"Product lookup failed with HTTP {product_status}")
        products = json.loads(product_payload)
        if not isinstance(products, list) or not products:
            fail("Seed product Digicel Airtime $5 was not found")
        product = products[0]
        product_id = str(product["id"])
        original_provider = product.get("external_provider")
        original_product_id = product.get("external_product_id")

        order_status, _, order_payload = gateway.request(
            "POST",
            "/rest/v1/topup_orders",
            body=json.dumps(
                {
                    "user_id": admin_id,
                    "carrier": "Digicel",
                    "product_type": "airtime",
                    "product_name": "Digicel Airtime $5",
                    "recipient_phone": "50900000000",
                    "recipient_name": "Phase Probe",
                    "amount_usd": 5,
                    "service_fee_usd": 0.99,
                    "total_usd": 5.99,
                    "status": "paid",
                    "payment_status": "paid",
                    "supplier_status": "not_sent",
                    "product_id": product_id,
                }
            ).encode(),
            headers={**gateway.service_headers(), "prefer": "return=representation"},
        )
        if order_status not in {200, 201}:
            fail(f"Probe order insert failed with HTTP {order_status}")
        orders = json.loads(order_payload)
        if not isinstance(orders, list) or not orders:
            fail("Probe order insert returned no row")
        order_id = str(orders[0]["id"])

        status, _, payload = gateway.request(
            "POST",
            "/functions/v1/admin-fulfillment-action",
            body=b'{"action":"list"}',
            headers=gateway.function_headers(admin_token),
        )
        listed = json.loads(payload)
        listed_ids = [item.get("id") for item in listed.get("orders", []) if isinstance(item, dict)]
        if order_id not in listed_ids:
            fail("admin order list did not read the probe order")
        assert_no_secrets("admin order list after probe", payload, configured_secrets)
        print("admin database connectivity: PASS")

        patch_status, _, _ = gateway.request(
            "PATCH",
            "/rest/v1/topup_products?id=eq." + urllib.parse.quote(product_id),
            body=json.dumps(
                {"external_provider": "dtone", "external_product_id": "phase02d-probe"}
            ).encode(),
            headers=gateway.service_headers(),
        )
        if patch_status not in {200, 204}:
            fail(f"Probe product mapping failed with HTTP {patch_status}")

        status, headers, payload = gateway.request(
            "POST",
            "/functions/v1/fulfill-topup",
            body=json.dumps(
                {"target_type": "topup_order", "target_id": order_id, "mode": "live_manual"}
            ).encode(),
            headers=gateway.function_headers(
                admin_token,
                {"x-fulfillment-admin-secret": gateway.env["FULFILLMENT_ADMIN_SECRET"]},
            ),
        )
        assert_result(
            "fulfill-topup missing supplier credentials",
            status,
            payload,
            500,
            "DTONE_NOT_CONFIGURED",
            configured_secrets,
        )
        assert_worker("fulfill-topup missing supplier credentials", headers)

        confirm_status, _, confirm_payload = gateway.request(
            "GET",
            "/rest/v1/topup_orders?select=supplier_status,supplier_reference&id=eq."
            + urllib.parse.quote(order_id),
            headers=gateway.service_headers(),
        )
        if confirm_status != 200:
            fail("Probe order reread failed")
        confirmed = json.loads(confirm_payload)
        if (
            not isinstance(confirmed, list)
            or not confirmed
            or confirmed[0].get("supplier_status") != "not_sent"
            or confirmed[0].get("supplier_reference") is not None
        ):
            fail("Missing supplier credentials changed the probe order")
        print("missing supplier credentials left the order unchanged: PASS")
    finally:
        if order_id:
            gateway.request(
                "DELETE",
                "/rest/v1/topup_orders?id=eq." + urllib.parse.quote(order_id),
                headers=gateway.service_headers(),
            )
        if product_id:
            gateway.request(
                "PATCH",
                "/rest/v1/topup_products?id=eq." + urllib.parse.quote(product_id),
                body=json.dumps(
                    {
                        "external_provider": original_provider,
                        "external_product_id": original_product_id,
                    }
                ).encode(),
                headers=gateway.service_headers(),
            )
        for user_id in created:
            delete_user(gateway, user_id)


def docker_logs(container: str) -> str:
    command = ["docker", "logs", container]
    if subprocess.run(["id", "-u"], check=True, capture_output=True, text=True).stdout.strip() != "0":
        command.insert(0, "sudo")
    completed = subprocess.run(command, check=False, capture_output=True, text=True)
    if completed.returncode != 0:
        fail(f"Unable to read logs for {container}")
    return completed.stdout + completed.stderr


def check_logs(secrets: list[str]) -> None:
    function_logs = docker_logs("boulio-supabase-functions")
    gateway_logs = docker_logs("boulio-supabase-gateway")
    combined = function_logs + "\n" + gateway_logs
    if "main function started" not in function_logs:
        fail("Edge Runtime main service did not report startup")
    if "Module not found" in function_logs or "Relative import path" in function_logs:
        fail("Edge Function dependency resolution failed")
    for secret in secrets:
        if secret in combined:
            fail("A configured secret appeared in function or gateway logs")
    print("Function logs and dependency startup: PASS")


def main() -> None:
    if len(sys.argv) > 2 or (len(sys.argv) == 2 and sys.argv[1] != "--isolated-auth"):
        fail(f"Usage: {Path(sys.argv[0]).name} [--isolated-auth]")
    env = load_env()
    secrets = secret_values(env)
    check_static_configuration()
    gateway = Gateway(env)
    check_runtime(gateway, secrets)
    if len(sys.argv) == 2:
        check_isolated_auth(gateway, secrets)
    check_logs(secrets)
    print("Edge Function verification: PASS")


if __name__ == "__main__":
    main()
