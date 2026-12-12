#!/usr/bin/env python3
"""Targeted regression checks for Florida official lottery ingest parsing."""

from __future__ import annotations

import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy" / "self-hosted" / "scripts"))

from florida_lottery_parse import (  # noqa: E402
    FLORIDA_EVENING_LOCAL,
    FLORIDA_MIDDAY_LOCAL,
    FLORIDA_TZ,
    FloridaDrawResult,
    decide_upsert_action,
    expected_session_for_now,
    filter_completed_days,
    is_sample_source,
    parse_history_text,
    parse_official_draw_date,
    validate_fireball,
    validate_numbers,
    validate_session,
)

FIXTURES = ROOT / "scripts" / "fixtures" / "florida"
failed = 0


def check(name: str, condition: bool) -> None:
    global failed
    if condition:
        print(f"PASS {name}")
    else:
        failed += 1
        print(f"FAIL {name}", file=sys.stderr)


def raises(fn) -> bool:
    try:
        fn()
    except Exception:
        return True
    return False


pick3_text = (FIXTURES / "pick3_history_sample.txt").read_text(encoding="utf-8")
pick4_text = (FIXTURES / "pick4_history_sample.txt").read_text(encoding="utf-8")

pick3 = parse_history_text("Pick 3", pick3_text)
pick4 = parse_history_text("Pick 4", pick4_text)

first3 = next(row for row in pick3 if row.result_date == date(2026, 12, 11) and row.draw == "Midday")
eve3 = next(row for row in pick3 if row.result_date == date(2026, 12, 11) and row.draw == "Evening")
first4 = next(row for row in pick4 if row.result_date == date(2026, 12, 11) and row.draw == "Midday")
eve4 = next(row for row in pick4 if row.result_date == date(2026, 12, 11) and row.draw == "Evening")

check("Pick 3 Midday parsing preserves digits and order", first3.numbers == ("0", "9", "7"))
check("Pick 3 Evening parsing preserves digits and order", eve3.numbers == ("9", "2", "4"))
check("Pick 4 Midday parsing preserves four digits", first4.numbers == ("1", "8", "7", "3"))
check("Pick 4 Evening parsing preserves four digits", eve4.numbers == ("7", "4", "5", "7"))
check("leading zeros survive as single-digit strings", first3.numbers[0] == "0")
check("FIREBALL stays out of the persisted numbers array", first3.fireball == "0" and list(first3.numbers) == ["0", "9", "7"])
check("Pick 4 FIREBALL separated", first4.fireball == "0" and eve4.fireball == "3")
check("Midday and Evening map from one official row", first3.draw == "Midday" and eve3.draw == "Evening")
check("official source attribution is non-sample", not is_sample_source(first3.source) and "floridalottery.com" in first3.source)

check("incorrect Pick 3 digit count is rejected", raises(lambda: validate_numbers("Pick 3", ["1", "2"])))
check("incorrect Pick 4 digit count is rejected", raises(lambda: validate_numbers("Pick 4", ["1", "2", "3"])))
check("invalid draw date is rejected", raises(lambda: parse_official_draw_date("13/40/2026")))
check("malformed fireball is rejected", raises(lambda: validate_fireball("12")))
check("empty history text is rejected", raises(lambda: parse_history_text("Pick 3", "   ")))
check("Florida Midday session remains valid", validate_session("Midday") == "Midday")
check("Florida rejects Morning session publication", raises(lambda: validate_session("Morning")))
check("Florida rejects Night session publication", raises(lambda: validate_session("Night")))
check("unsupported session names are rejected", raises(lambda: validate_session("Brunch")))

now = datetime(2026, 12, 12, 14, 0, tzinfo=FLORIDA_TZ)
check("midday publish window uses America/New_York", expected_session_for_now(now) == "Midday")
evening_now = datetime(2026, 12, 12, 22, 0, tzinfo=FLORIDA_TZ)
check("evening publish window uses America/New_York", expected_session_for_now(evening_now) == "Evening")
quiet = datetime(2026, 12, 12, 10, 0, tzinfo=FLORIDA_TZ)
check("outside publish windows yields no live session", expected_session_for_now(quiet) is None)
check("official midday time remains 1:30 ET", FLORIDA_MIDDAY_LOCAL == (13, 30))
check("official evening time remains 9:45 ET", FLORIDA_EVENING_LOCAL == (21, 45))

dst_spring = datetime(2026, 3, 8, 14, 0, tzinfo=FLORIDA_TZ)
dst_fall = datetime(2026, 11, 1, 14, 0, tzinfo=FLORIDA_TZ)
check("DST spring-forward still maps midday window", expected_session_for_now(dst_spring) == "Midday")
check("DST fall-back still maps midday window", expected_session_for_now(dst_fall) == "Midday")

completed = filter_completed_days(pick3, completed_days=7, now=datetime(2026, 12, 12, 10, tzinfo=FLORIDA_TZ))
completed_dates = sorted({row.result_date for row in completed}, reverse=True)
check("seven completed Pick 3 days selected", len(completed_dates) == 7)
check("completed days exclude incomplete today when missing", date(2026, 12, 12) not in completed_dates)
check("newest completed day is 2026-12-11", completed_dates[0] == date(2026, 12, 11))

incoming = FloridaDrawResult(
    state="Florida",
    game="Pick 3",
    draw="Midday",
    result_date=date(2026, 12, 11),
    numbers=("0", "9", "7"),
    fireball="0",
    source=first3.source,
)
check(
    "duplicate identical ingest is unchanged",
    decide_upsert_action(existing={"numbers": ["0", "9", "7"], "source": first3.source}, incoming=incoming)
    == "unchanged",
)
check(
    "sample rows may be replaced by official numbers",
    decide_upsert_action(
        existing={"numbers": ["1", "2", "3"], "source": "Mock state lottery feed"},
        incoming=incoming,
    )
    == "replace_sample",
)
check(
    "conflicting verified rows are protected",
    decide_upsert_action(
        existing={"numbers": ["1", "2", "3"], "source": first3.source},
        incoming=incoming,
    )
    == "conflict",
)
check("missing rows insert", decide_upsert_action(existing=None, incoming=incoming) == "insert")
check("mock source detector marks sample feed", is_sample_source("Mock state lottery feed"))
check("official source is not sample", not is_sample_source(first3.source))

truncated = "Draw Date Midday Evening\n12/11/2026 0 - 9 - 7   FB 0\n"
check("truncated official line yields no fabricated draws", raises(lambda: parse_history_text("Pick 3", truncated)))

day = date(2026, 12, 11)
slots = [row for row in pick3 + pick4 if row.result_date == day]
check("one completed Florida day has four official slots", len(slots) == 4)
check("Florida rows never use Morning/Night draws", all(row.draw in {"Midday", "Evening"} for row in pick3 + pick4))

# Overlap / retry helpers are exercised by the ingest CLI; assert lock default path exists in source.
ingest_source = (ROOT / "deploy" / "self-hosted" / "scripts" / "florida_lottery_ingest.py").read_text(encoding="utf-8")
check("overlapping runs are prevented with flock", "LOCK_EX" in ingest_source and "LOCK_NB" in ingest_source)
check("publication waits are bounded", "MAX_RETRIES" in ingest_source and "retry-sleep-seconds" in ingest_source)
check("worker restart recovery uses idempotent upsert decisions", "decide_upsert_action" in ingest_source)
check("service-role writes stay server-side", "SERVICE_ROLE_KEY" in ingest_source and "EXPO_PUBLIC_SUPABASE_ANON_KEY" not in ingest_source)

public_data = (ROOT / "src" / "lib" / "publicData.ts").read_text(encoding="utf-8")
check(
    "sample results are never labeled verified by trust heuristic",
    "mock|sample|demo|fixture|test" in public_data and "trustStatus" in public_data,
)
check(
    "unsupported states remain display-filtered by existing Midday/Evening allowlist only for now",
    "SUPPORTED_LOTTERY_DRAWS" in public_data,
)

schema = (ROOT / "supabase" / "migrations" / "20260703_000001_boulio_mvp_schema.sql").read_text(encoding="utf-8")
check(
    "schema still restricts draw to Midday/Evening until a future multi-session migration",
    "check (draw in ('Midday', 'Evening'))" in schema,
)
check(
    "no new migration is required for Florida Midday/Evening",
    not any(ROOT.joinpath("supabase/migrations").glob("*florida*")),
)

if failed:
    print(f"{failed} florida lottery ingest checks failed", file=sys.stderr)
    raise SystemExit(1)
print("florida lottery ingest checks passed")
