import importlib.util
import io
import json
from pathlib import Path
import unittest
from urllib.parse import parse_qs, urlparse


script = Path(__file__).with_name("import-commercial-dtone-production.py")
spec = importlib.util.spec_from_file_location("catalog_import", script)
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)


def fixed_product(product_id, operator):
    return {
        "id": product_id, "name": f"Test bundle {product_id}",
        "type": "FIXED_VALUE_RECHARGE",
        "operator": {"name": operator, "country": {"iso_code": "HTI"}},
        "service": {"id": 1, "subservice": {"id": 12}},
        "required_credit_party_identifier_fields": [["mobile_number"]],
        "source": {"amount": 2, "unit": "USD", "unit_type": "CURRENCY"},
        "prices": {
            "wholesale": {"amount": 1.75, "fee": 0.10,
                          "unit": "USD", "unit_type": "CURRENCY"},
            "retail": {"amount": 2.25, "unit": "USD", "unit_type": "CURRENCY"},
        },
        "benefits": [{"type": "DATA", "unit": "GB", "unit_type": "DATA",
                      "amount": {"base": 2, "promotion_bonus": 0,
                                 "total_excluding_tax": 2,
                                 "total_including_tax": 2}}],
    }



def ranged_product(carrier):
    product_id, operator, minimum, maximum = {
        "Digicel": (42439, "Digicel Haiti", 83, 7300),
        "Natcom": (11213, "Natcom Haiti", 30, 7000),
    }[carrier]

    product = fixed_product(product_id, operator)
    product["type"] = "RANGED_VALUE_RECHARGE"
    product["name"] = "Open_Range"
    product["service"]["subservice"]["id"] = 11

    product["source"]["amount"] = {
        "min": 0.583587014435823,
        "max": 51.32753259495792,
    }

    product["prices"]["wholesale"]["amount"] = {
        "min": 0.59, "max": 51.33,
    }
    product["prices"]["wholesale"]["fee"] = 0

    product["prices"]["retail"]["amount"] = {
        "min": 0.66, "max": 57.04,
    }

    product["benefits"] = [{
        "type": "CREDITS",
        "unit": "HTG",
        "unit_type": "CURRENCY",
        "amount": {
            "base": {"min": minimum, "max": maximum},
            "promotion_bonus": {"min": 0, "max": 0},
            "total_excluding_tax": {"min": minimum, "max": maximum},
            "total_including_tax": {"min": minimum, "max": maximum},
        },
    }]

    return product


class MockResponse(io.BytesIO):
    def __init__(self, rows, total):
        super().__init__(json.dumps(rows).encode())
        self.status = 200
        self.headers = {"x-total": str(total)}


class CatalogImportTests(unittest.TestCase):
    def test_short_final_page_and_mapping(self):
        products = [fixed_product(i + 1, "Digicel Haiti" if i < 36
                                  else "Natcom Haiti") for i in range(71)]
        pages = []

        def fetch(request, timeout):
            self.assertEqual(timeout, 20)
            self.assertEqual(urlparse(request.full_url).path, "/v1/products")
            query = parse_qs(urlparse(request.full_url).query)
            page = int(query["page"][0])
            pages.append(page)
            self.assertEqual(query["country_iso_code"], ["HTI"])
            return MockResponse(products[(page - 1) * 50:page * 50], 71)

        retrieved = catalog.retrieve_catalog(catalog.PRODUCTION_BASE,
                                             "mock-user", "mock-password", fetch)
        rows, unsupported, invalid, counts = catalog.plan_import(
            retrieved, "2026-12-20T00:00:00+00:00")
        self.assertEqual(pages, [1, 2])
        self.assertEqual(len(rows), 71)
        self.assertEqual(counts, {"Digicel": 36, "Natcom": 35})
        self.assertEqual((unsupported, invalid), ([], []))
        self.assertEqual(rows[0]["supplier_cost_usd"], "1.75")
        self.assertEqual(rows[0]["supplier_fee_usd"], "0.10")
        self.assertEqual(rows[0]["product_type"], "data")
        self.assertIn("ON CONFLICT", catalog.import_sql(rows))
        self.assertIn("active=false", catalog.import_sql(rows))

    def test_ranged_reported_and_invalid_fixed_rejected(self):
        ranged = fixed_product(99, "Digicel Haiti")
        ranged["type"] = "RANGED_VALUE_RECHARGE"
        ranged["prices"]["wholesale"]["amount"] = {"min": 0.1, "max": 9.9}
        ranged["source"]["amount"] = {"min": 0.1, "max": 10}
        for key in ("base", "total_excluding_tax", "total_including_tax"):
            ranged["benefits"][0]["amount"][key] = {"min": 1, "max": 10}
        invalid = fixed_product(100, "Natcom Haiti")
        invalid["prices"]["wholesale"]["unit"] = "HTG"
        rows, unsupported, rejected, _ = catalog.plan_import(
            [ranged, invalid], "2026-12-20T00:00:00+00:00")
        self.assertEqual(rows, [])
        self.assertEqual(unsupported[0]["id"], 99)
        self.assertIn("ranged", unsupported[0]["reason"])
        self.assertEqual(rejected[0]["id"], 100)
        self.assertIn("currency", rejected[0]["reason"])


    def test_supported_ranged_airtime_products(self):
        rows, unsupported, invalid, counts = catalog.plan_import(
            [ranged_product("Digicel"), ranged_product("Natcom")],
            "2027-01-02T00:00:00+00:00",
        )

        self.assertEqual(len(rows), 2)
        self.assertEqual((unsupported, invalid), ([], []))
        self.assertEqual(counts, {"Digicel": 1, "Natcom": 1})
        self.assertEqual(
            rows[0]["source_max_usd"], "51.32753259495792"
        )
        self.assertEqual(rows[0]["wholesale_max_usd"], "51.33")
        self.assertEqual(
            rows[0]["fulfillment_mode"], "ranged_source_amount"
        )
        self.assertEqual(
            rows[0]["recipient_benefits"][0]["amount"]
            ["total_including_tax"]["max"], 7300
        )
        self.assertNotIn("supplier_cost_usd", rows[0])

    def test_invalid_ranged_metadata_rejected(self):
        for field in ("source", "retail", "benefit", "range"):
            with self.subTest(field=field):
                product = ranged_product("Digicel")

                if field == "source":
                    product["source"]["unit"] = "HTG"
                elif field == "retail":
                    product["prices"]["retail"]["unit"] = "HTG"
                elif field == "benefit":
                    product["benefits"][0]["unit"] = "USD"
                else:
                    product["source"]["amount"]["max"] = 0

                rows, unsupported, invalid, _ = catalog.plan_import(
                    [product], "2027-01-02T00:00:00+00:00"
                )

                self.assertEqual(rows, [])
                self.assertEqual(unsupported, [])
                self.assertEqual(len(invalid), 1)

    def test_ranged_import_sql_isolated(self):
        rows, _, _, _ = catalog.plan_import(
            [ranged_product("Digicel"), ranged_product("Natcom")],
            "2027-01-02T00:00:00+00:00",
        )

        sql = catalog.ranged_import_sql(rows)

        self.assertIn(
            "public.commercial_supplier_ranged_products", sql
        )
        self.assertNotIn(
            "public.commercial_supplier_products", sql
        )
        self.assertIn("active = false", sql)
        self.assertIn("PRODUCTION_CATALOG_IMPORT_BLOCKED", sql)
        self.assertIn("RANGED_CATALOG_IMPORT_VERIFICATION_FAILED", sql)

    def test_ranged_import_rejects_incomplete_or_mixed_selection(self):
        rows, _, _, _ = catalog.plan_import(
            [
                ranged_product("Digicel"),
                ranged_product("Natcom"),
                fixed_product(123, "Digicel Haiti"),
            ],
            "2027-01-02T00:00:00+00:00",
        )

        for selection in ([], rows[:1], rows, [rows[0], rows[2]]):
            with self.assertRaises(ValueError):
                catalog.ranged_import_sql(selection)

    def test_duplicate_page_id_fails(self):
        product = fixed_product(1, "Digicel Haiti")
        def fetch(request, timeout):
            page = int(parse_qs(urlparse(request.full_url).query)["page"][0])
            return MockResponse([product] * 50 if page == 1 else [product], 51)
        with self.assertRaisesRegex(ValueError, "duplicate supplier product id"):
            catalog.retrieve_catalog(catalog.PRODUCTION_BASE,
                                     "mock-user", "mock-password", fetch)


if __name__ == "__main__":
    unittest.main()
