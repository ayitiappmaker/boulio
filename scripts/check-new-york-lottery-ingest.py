#!/usr/bin/env python3
"""Targeted New York source, recovery, and persistence checks."""

import sys
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/self-hosted/scripts"))
import new_york_lottery_ingest as ingest
from new_york_lottery_parse import NY_TZ, Result, expected_slots, parse_rows


class NewYorkTests(unittest.TestCase):
    def test_mapping_zero_padding_and_supplements(self):
        rows, conflicts, malformed = parse_rows([{"draw_date": "2026-12-11T00:00:00.000",
            "midday_daily": "7", "evening_daily": "977", "midday_win_4": "607",
            "evening_win_4": "3303", "midday_daily_sum": 7, "midday_win_4_booster": "9"}])
        self.assertEqual((len(rows), conflicts, malformed), (4, set(), set()))
        self.assertEqual(rows[(date(2026, 12, 11), "Midday", "Pick 3")].numbers, ("0", "0", "7"))
        self.assertEqual(rows[(date(2026, 12, 11), "Midday", "Pick 4")].numbers, ("0", "6", "0", "7"))

    def test_partial_and_malformed(self):
        rows, _, bad = parse_rows([{"draw_date": "2026-12-11T00:00:00.000", "midday_daily": "123",
                                      "evening_daily": "12x", "midday_win_4": "4567"}])
        self.assertEqual(len(rows), 2)
        self.assertIn((date(2026, 12, 11), "Evening", "Pick 3"), bad)
        with self.assertRaises(ValueError):
            parse_rows({"bad": "shape"})
        with self.assertRaises(ValueError):
            parse_rows([{"midday_daily": "123"}])

    def test_conflicting_identity_excluded(self):
        rows, bad, _ = parse_rows([{"draw_date": "2026-12-11T00:00:00.000", "midday_daily": "123",
                                    "midday_win_4": "4567"},
                                   {"draw_date": "2026-12-11T00:00:00.000", "midday_daily": "124"}])
        self.assertNotIn((date(2026, 12, 11), "Midday", "Pick 3"), rows)
        self.assertIn((date(2026, 12, 11), "Midday", "Pick 3"), bad)
        self.assertIn((date(2026, 12, 11), "Midday", "Pick 4"), rows)

    def test_calendar_dst_and_recovery(self):
        self.assertEqual(len(expected_slots(datetime(2026, 12, 12, 13, 0, tzinfo=NY_TZ), backfill_days=7)), 28)
        before = expected_slots(datetime(2026, 3, 8, 14, 29, tzinfo=NY_TZ), recovery_days=0)
        after = expected_slots(datetime(2026, 3, 8, 14, 30, tzinfo=NY_TZ), recovery_days=0)
        self.assertEqual((len(before), len(after)), (0, 2))
        self.assertEqual(len(expected_slots(datetime(2026, 11, 1, 22, 30, tzinfo=NY_TZ), recovery_days=3)), 16)

    def test_sample_atomic_and_duplicate(self):
        row = Result(date(2026, 12, 11), "Midday", "Pick 3", ("0", "0", "7"))
        with patch.object(ingest, "existing_row", return_value={"id": 1, "source": row.source,
                                                                 "numbers": ["0", "0", "7"]}):
            self.assertEqual(ingest.persist("http://127.0.0.1:1", "key", row), "unchanged")
        with patch.object(ingest, "existing_row", return_value={"id": 1, "source": "Mock state lottery feed",
                                                                 "numbers": ["1", "2", "3"]}), \
             patch.object(ingest, "request_json", return_value=[{"source": row.source}]) as request:
            self.assertEqual(ingest.persist("http://127.0.0.1:1", "key", row), "replaced_sample")
            self.assertIn("source=eq.Mock", request.call_args.args[0])
        with patch.object(ingest, "existing_row", return_value={"id": 1, "source": "other official",
                                                                 "numbers": ["1", "2", "3"]}):
            self.assertEqual(ingest.persist("http://127.0.0.1:1", "key", row), "conflict")

    def test_missing_publication_and_failed_write(self):
        now = datetime(2026, 12, 12, 14, 35, tzinfo=NY_TZ)
        with patch.object(ingest, "fetch_source", return_value=[{"draw_date": "2026-12-12T00:00:00.000",
                                                                  "midday_daily": "7"}]):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
            self.assertEqual((code, report["expected_slots"], report["verified_slots"]), (1, 2, 1))
        with patch.object(ingest, "fetch_source", side_effect=OSError("offline")):
            with self.assertRaises(OSError):
                ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
        with patch.object(ingest, "fetch_source", return_value=[{"draw_date": "2026-12-12T00:00:00.000",
                                                                  "midday_daily": "7", "midday_win_4": "1234"}]), \
             patch.object(ingest, "config", return_value=("http://127.0.0.1:1", "key")), \
             patch.object(ingest, "persist", side_effect=["inserted", ValueError("db down")]):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=False)
            self.assertEqual((code, report["verified_slots"], len(report["failed_writes"])), (1, 1, 1))


if __name__ == "__main__":
    unittest.main()
