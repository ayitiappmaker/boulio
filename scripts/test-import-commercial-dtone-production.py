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
