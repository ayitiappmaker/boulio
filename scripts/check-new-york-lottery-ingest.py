#!/usr/bin/env python3
"""Targeted New York source, recovery, and persistence checks."""

import sys
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/self-hosted/scripts"))
import new_york_lottery_ingest as ingest
from new_york_lottery_parse import NY_TZ, Result, expected_slots, parse_live_draws, parse_rows

EMPTY_LIVE = {"data": {"numbers": {"draws": []}, "win4": {"draws": []}}}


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
        before_evening = expected_slots(datetime(2026, 12, 12, 22, 29, tzinfo=NY_TZ), backfill_days=7)
        at_evening = expected_slots(datetime(2026, 12, 12, 22, 30, tzinfo=NY_TZ), backfill_days=7)
        self.assertEqual((len(before_evening), min(s[0] for s in before_evening), max(s[0] for s in before_evening)),
                         (28, date(2026, 12, 5), date(2026, 12, 11)))
        self.assertEqual((len(at_evening), min(s[0] for s in at_evening), max(s[0] for s in at_evening)),
                         (28, date(2026, 12, 6), date(2026, 12, 12)))
        before = expected_slots(datetime(2026, 3, 8, 14, 29, tzinfo=NY_TZ), recovery_days=0)
        after = expected_slots(datetime(2026, 3, 8, 14, 30, tzinfo=NY_TZ), recovery_days=0)
        self.assertEqual((len(before), len(after)), (0, 2))
        self.assertEqual(len(expected_slots(datetime(2026, 11, 1, 22, 30, tzinfo=NY_TZ), recovery_days=3)), 16)

    def test_live_source_explicit_sessions_and_zero_digits(self):
        midnight = int(datetime(2026, 12, 11, tzinfo=NY_TZ).timestamp() * 1000)
        draw = lambda game, period, digits: {"gameName": game, "drawPeriod": period,
            "drawTime": midnight, "status": 22,
            "results": [{"primary": digits, "prizeTierId": "Regular"}]}
        payload = {"data": {"numbers": {"draws": [draw("numbers", 1, ["0", "0", "7"]),
            draw("numbers", 2, ["9", "7", "7"])]},
            "win4": {"draws": [draw("win4", 1, ["0", "6", "0", "7"])]}}}
        rows, conflicts, bad = parse_live_draws(payload)
        self.assertEqual((len(rows), conflicts, bad), (3, set(), set()))
        self.assertEqual(rows[(date(2026, 12, 11), "Midday", "Pick 3")].numbers, ("0", "0", "7"))
        self.assertEqual(rows[(date(2026, 12, 11), "Midday", "Pick 4")].numbers, ("0", "6", "0", "7"))
        with self.assertRaises(ValueError):
            parse_live_draws({"data": {"numbers": {"draws": []}}})
        payload["data"]["numbers"]["draws"].append(draw("numbers", 1, ["0", "0", "8"]))
        rows, conflicts, _ = parse_live_draws(payload)
        self.assertIn((date(2026, 12, 11), "Midday", "Pick 3"), conflicts)
        self.assertNotIn((date(2026, 12, 11), "Midday", "Pick 3"), rows)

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
                                                                  "midday_daily": "7"}]), \
             patch.object(ingest, "fetch_live_source", return_value=EMPTY_LIVE):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
            self.assertEqual((code, report["expected_slots"], report["verified_slots"]), (1, 2, 1))
        with patch.object(ingest, "fetch_source", side_effect=OSError("offline")), \
             patch.object(ingest, "fetch_live_source", return_value=EMPTY_LIVE):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
            self.assertEqual((code, report["source_errors"], report["verified_slots"]),
                             (1, ["historical"], 0))
        with patch.object(ingest, "fetch_source", return_value=[{"draw_date": "2026-12-12T00:00:00.000",
                                                                  "midday_daily": "7", "midday_win_4": "1234"}]), \
             patch.object(ingest, "fetch_live_source", return_value=EMPTY_LIVE), \
             patch.object(ingest, "config", return_value=("http://127.0.0.1:1", "key")), \
             patch.object(ingest, "persist", side_effect=["inserted", ValueError("db down")]):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=False)
            self.assertEqual((code, report["verified_slots"], len(report["failed_writes"])), (1, 1, 1))

    def test_after_evening_today_is_expected_and_missing(self):
        now = datetime(2026, 12, 12, 22, 30, tzinfo=NY_TZ)
        historical = [{"draw_date": f"2026-12-{day:02d}T00:00:00.000",
                       "midday_daily": "123", "evening_daily": "234",
                       "midday_win_4": "3456", "evening_win_4": "4567"}
                      for day in range(6, 12)]
        with patch.object(ingest, "fetch_source", return_value=historical), \
             patch.object(ingest, "fetch_live_source", return_value=EMPTY_LIVE):
            code, report = ingest.run(now, backfill_days=7, recovery_days=0, dry_run=True)
        self.assertEqual((code, report["expected_slots"], report["verified_slots"],
                          len(report["missing_slots"])), (1, 28, 24, 4))
        self.assertTrue(all("2026, 12, 12" in slot for slot in report["missing_slots"]))

    def test_current_source_failure_does_not_block_historical(self):
        now = datetime(2026, 12, 12, 14, 35, tzinfo=NY_TZ)
        historical = [{"draw_date": "2026-12-12T00:00:00.000",
                       "midday_daily": "123", "midday_win_4": "4567"}]
        with patch.object(ingest, "fetch_source", return_value=historical), \
             patch.object(ingest, "fetch_live_source", side_effect=OSError("offline")):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
        self.assertEqual((code, report["verified_slots"], report["source_errors"]),
                         (0, 2, ["current"]))

    def test_cross_source_conflict_excludes_only_that_slot(self):
        now = datetime(2026, 12, 12, 14, 35, tzinfo=NY_TZ)
        midnight = int(datetime(2026, 12, 12, tzinfo=NY_TZ).timestamp() * 1000)
        live = {"data": {"numbers": {"draws": [{"gameName": "numbers", "drawPeriod": 1,
            "drawTime": midnight, "status": 22,
            "results": [{"primary": ["9", "9", "9"], "prizeTierId": "Regular"}]}]},
            "win4": {"draws": []}}}
        historical = [{"draw_date": "2026-12-12T00:00:00.000",
                       "midday_daily": "123", "midday_win_4": "4567"}]
        with patch.object(ingest, "fetch_source", return_value=historical), \
             patch.object(ingest, "fetch_live_source", return_value=live):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
        self.assertEqual((code, report["verified_slots"], len(report["conflicting_slots"])),
                         (1, 1, 1))

    def test_historical_failure_does_not_block_current(self):
        now = datetime(2026, 12, 12, 14, 35, tzinfo=NY_TZ)
        midnight = int(datetime(2026, 12, 12, tzinfo=NY_TZ).timestamp() * 1000)
        def draw(game, digits):
            return {"gameName": game, "drawPeriod": 1, "drawTime": midnight,
                    "status": 22, "results": [{"primary": digits, "prizeTierId": "Regular"}]}
        live = {"data": {"numbers": {"draws": [draw("numbers", ["0", "0", "7"])]},
                         "win4": {"draws": [draw("win4", ["0", "6", "0", "7"])]}}}
        with patch.object(ingest, "fetch_source", side_effect=OSError("offline")), \
             patch.object(ingest, "fetch_live_source", return_value=live):
            code, report = ingest.run(now, backfill_days=0, recovery_days=0, dry_run=True)
        self.assertEqual((code, report["verified_slots"], report["source_errors"]),
                         (0, 2, ["historical"]))


if __name__ == "__main__":
    unittest.main()
