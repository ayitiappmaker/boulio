#!/usr/bin/env python3
"""Targeted Georgia official ingest behavior checks."""

import sys
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/self-hosted/scripts"))
import georgia_lottery_ingest as ingest
from georgia_lottery_parse import GEORGIA_TZ, Result, expected_slots, parse_draws


def draw(day: date, name: str, game: str, digits: list[str], status: str = "PAYABLE") -> dict:
    stamp = int(datetime(day.year, day.month, day.day, 12, tzinfo=GEORGIA_TZ).timestamp() * 1000)
    return {"gameName": game, "name": name, "drawTime": stamp, "status": status,
            "results": [{"drawType": "Regular", "primary": digits, "prizeTierId": "0"},
                        {"drawType": "Extra", "primary": ["9"]}]}


class GeorgiaTests(unittest.TestCase):
    def test_game_sessions_zeros_and_supplements(self):
        today = date(2026, 12, 12)
        payload = {"draws": [draw(today, session, game, digits)
            for session, digits in (("MIDDAY", ["0", "2", "8"]),
                                   ("EVENING", ["3", "8", "5"]),
                                   ("NIGHT", ["5", "8", "9"]))
            for game in ("CASH 3",)] + [draw(today, session, "CASH 4", ["0", "8", "1", "4"])
                                      for session in ("MIDDAY", "EVENING", "NIGHT")]}
        rows, conflicts, malformed = parse_draws(payload)
        self.assertEqual((len(rows), conflicts, malformed), (6, set(), set()))
        self.assertEqual(rows[(today, "Midday", "Pick 3")].numbers, ("0", "2", "8"))
        self.assertEqual(rows[(today, "Night", "Pick 4")].numbers, ("0", "8", "1", "4"))
        self.assertEqual(rows[(today, "Midday", "Pick 3")].as_row()["state"], "Georgia")

    def test_malformed_and_partial_publication(self):
        today = date(2026, 12, 12)
        rows, _, bad = parse_draws({"draws": [draw(today, "MIDDAY", "CASH 3", ["1", "2", "3"]),
            draw(today, "MIDDAY", "CASH 4", ["1", "2", "x", "4"]),
            draw(today, "EVENING", "CASH 3", ["4", "5", "6"], "OPEN")]})
        self.assertEqual(len(rows), 1)
        self.assertIn((today, "Midday", "Pick 4"), bad)
        self.assertNotIn((today, "Evening", "Pick 3"), rows)
        with self.assertRaises(ValueError):
            parse_draws({"error": "bad response"})
        with self.assertRaises(ValueError):
            parse_draws({"draws": [draw(today, "MORNING", "CASH 3", ["1", "2", "3"])]})

    def test_conflicting_identity_excluded(self):
        today = date(2026, 12, 12)
        rows, bad, _ = parse_draws({"draws": [draw(today, "NIGHT", "CASH 3", ["1", "2", "3"]),
            draw(today, "NIGHT", "CASH 3", ["1", "2", "4"]),
            draw(today, "NIGHT", "CASH 4", ["4", "5", "6", "7"])]})
        self.assertIn((today, "Night", "Pick 3"), bad)
        self.assertNotIn((today, "Night", "Pick 3"), rows)
        self.assertIn((today, "Night", "Pick 4"), rows)

    def test_seven_day_and_night_boundary(self):
        before = expected_slots(datetime(2026, 12, 12, 23, 33, tzinfo=GEORGIA_TZ), backfill_days=7)
        after = expected_slots(datetime(2026, 12, 12, 23, 34, tzinfo=GEORGIA_TZ), backfill_days=7)
        self.assertEqual((len(before), max(slot[0] for slot in before)), (42, date(2026, 12, 11)))
        self.assertEqual((len(after), max(slot[0] for slot in after)), (42, date(2026, 12, 12)))
        self.assertEqual(len(expected_slots(datetime(2026, 3, 8, 12, 28, tzinfo=GEORGIA_TZ), recovery_days=0)), 0)
        self.assertEqual(len(expected_slots(datetime(2026, 3, 8, 12, 29, tzinfo=GEORGIA_TZ), recovery_days=0)), 2)
        self.assertEqual(len(expected_slots(datetime(2026, 11, 1, 23, 34, tzinfo=GEORGIA_TZ), recovery_days=0)), 6)

    def test_after_midnight_recovers_prior_night(self):
        now = datetime(2026, 12, 13, 0, 5, tzinfo=GEORGIA_TZ)
        yesterday = date(2026, 12, 12)
        self.assertIn((yesterday, "Night", "Pick 3"), expected_slots(now, recovery_days=3))
        rows, _, _ = parse_draws({"draws": [draw(yesterday, "NIGHT", "CASH 3", ["0", "1", "2"])]})
        self.assertEqual(rows[(yesterday, "Night", "Pick 3")].result_date, yesterday)

    def test_persistence_duplicate_conflict_and_atomic_sample(self):
        row = Result(date(2026, 12, 12), "Night", "Pick 3", ("0", "1", "2"))
        with patch.object(ingest, "existing_row", return_value={"id": 1, "source": row.source,
                                                                 "numbers": ["0", "1", "2"]}):
            self.assertEqual(ingest.persist("http://127.0.0.1:1", "key", row), "unchanged")
        with patch.object(ingest, "existing_row", return_value={"id": 1, "source": "other official",
                                                                 "numbers": ["0", "1", "2"]}):
            self.assertEqual(ingest.persist("http://127.0.0.1:1", "key", row), "conflict")
        with patch.object(ingest, "existing_row", return_value={"id": 1, "source": "Mock state lottery feed",
                                                                 "numbers": ["1", "2", "3"]}), \
             patch.object(ingest, "request_json", return_value=[{"source": row.source}]) as request:
            self.assertEqual(ingest.persist("http://127.0.0.1:1", "key", row), "replaced_sample")
            self.assertIn("source=eq.Mock", request.call_args.args[0])

    def test_partial_write_and_source_failure(self):
        now = datetime(2026, 12, 12, 12, 35, tzinfo=GEORGIA_TZ)
        data = {"draws": [draw(date(2026, 12, 12), "MIDDAY", "CASH 3", ["0", "1", "2"]),
                          draw(date(2026, 12, 12), "MIDDAY", "CASH 4", ["0", "1", "2", "3"])]}
        with patch.object(ingest, "fetch_official", return_value=data), \
             patch.object(ingest, "config", return_value=("http://127.0.0.1:1", "key")), \
             patch.object(ingest, "persist", side_effect=["inserted", OSError("db down")]):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=False)
        self.assertEqual((code, report["verified_slots"], len(report["failed_writes"])), (1, 1, 1))
        with patch.object(ingest, "fetch_official", side_effect=OSError("source down")):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
        self.assertEqual((code, report["verified_slots"], len(report["source_errors"])), (1, 0, 1))

    def test_backfill_unpublished_today_missing(self):
        now = datetime(2026, 12, 12, 23, 35, tzinfo=GEORGIA_TZ)
        draws = [draw(date(2026, 12, 12) - timedelta(days=offset), session, game,
                      ["1", "2", "3"] if game == "CASH 3" else ["1", "2", "3", "4"])
                 for offset in range(1, 7) for session in ("MIDDAY", "EVENING", "NIGHT")
                 for game in ("CASH 3", "CASH 4")]
        with patch.object(ingest, "fetch_official", return_value={"draws": draws}):
            code, report = ingest.run(now, backfill_days=7, recovery_days=0, dry_run=True)
        self.assertEqual((code, report["expected_slots"], report["verified_slots"],
                          len(report["missing_slots"])), (1, 42, 36, 6))


if __name__ == "__main__":
    unittest.main()
