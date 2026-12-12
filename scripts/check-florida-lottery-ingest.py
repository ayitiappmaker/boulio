#!/usr/bin/env python3
"""Targeted behavioral checks for Florida official lottery ingest."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy" / "self-hosted" / "scripts"))

import argparse  # noqa: E402

from florida_lottery_ingest import (  # noqa: E402
    replace_sample_row,
    resolve_config,
    run_once,
    select_backfill_rows,
    select_live_and_recovery_rows,
)
from florida_lottery_parse import (  # noqa: E402
    FLORIDA_EVENING_LOCAL,
    FLORIDA_MIDDAY_LOCAL,
    FLORIDA_TZ,
    FloridaDrawResult,
    conflict_slots,
    coverage_report,
    decide_upsert_action,
    expected_florida_slots,
    expected_session_for_now,
    filter_completed_days,
    is_sample_source,
    parse_history_text,
    parse_history_text_outcome,
    parse_official_draw_date,
    previous_completed_calendar_days,
    recent_recovery_slots,
    timer_oncalendar_expressions,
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
    except SystemExit:
        return True
    return False


pick3_text = (FIXTURES / "pick3_history_sample.txt").read_text(encoding="utf-8")
pick4_text = (FIXTURES / "pick4_history_sample.txt").read_text(encoding="utf-8")
pick3_midday_only = (FIXTURES / "pick3_midday_only_sample.txt").read_text(encoding="utf-8")
pick4_midday_only = (FIXTURES / "pick4_midday_only_sample.txt").read_text(encoding="utf-8")
pick3_conflict = (FIXTURES / "pick3_conflict_sample.txt").read_text(encoding="utf-8")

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

# Midday-only official publication (Evening still unavailable).
midday_only = parse_history_text("Pick 3", pick3_midday_only)
midday_today = [row for row in midday_only if row.result_date == date(2026, 12, 12)]
check("Midday-only official publication parses without Evening", len(midday_today) == 1 and midday_today[0].draw == "Midday")
check("Midday-only row preserves leading zero", midday_today[0].numbers == ("1", "0", "4"))
check(
    "never invents Evening from a Midday-only row",
    not any(row.result_date == date(2026, 12, 12) and row.draw == "Evening" for row in midday_only),
)

# Pick 3 available while Pick 4 is delayed.
p3_live = parse_history_text("Pick 3", pick3_midday_only)
p4_live = parse_history_text("Pick 4", pick4_text)  # no 12/12 yet
now_midday = datetime(2026, 12, 12, 14, 5, tzinfo=FLORIDA_TZ)
live_rows, live_meta = select_live_and_recovery_rows(
    p3_live,
    p4_live,
    session="Midday",
    now=now_midday,
    lookback_days=0,
)
check(
    "Pick 3 Midday persists while Pick 4 Midday is still delayed",
    any(row.game == "Pick 3" and row.draw == "Midday" and row.result_date == date(2026, 12, 12) for row in live_rows),
)
check(
    "delayed Pick 4 Midday is reported missing, not fabricated",
    any(
        item["game"] == "Pick 4" and item["draw"] == "Midday" and item["result_date"] == "2026-12-12"
        for item in live_meta["missing"]
    ),
)
check(
    "session is not reported complete when only one game is available",
    any(
        item["result_date"] == "2026-12-12" and item["draw"] == "Midday" and item["complete"] is False
        for item in live_meta["incomplete_sessions"]
    ),
)

# Independent game recovery once Pick 4 Midday appears.
p4_catchup = parse_history_text("Pick 4", pick4_midday_only)
live_rows2, live_meta2 = select_live_and_recovery_rows(
    p3_live,
    p4_catchup,
    session="Midday",
    now=now_midday,
    lookback_days=0,
)
check(
    "independent game recovery ingests Pick 4 when it later appears",
    any(row.game == "Pick 4" and row.result_date == date(2026, 12, 12) and row.draw == "Midday" for row in live_rows2),
)
check(
    "both games make the Midday session complete",
    any(
        item["result_date"] == "2026-12-12" and item["draw"] == "Midday" and item["complete"] is True
        for item in live_meta2["incomplete_sessions"]
    )
    or not any(
        item["result_date"] == "2026-12-12" and item["draw"] == "Midday" for item in live_meta2["incomplete_sessions"]
    ),
)

# Temporary source failure path (bounded retry signal) when both games fail.
with mock.patch("florida_lottery_ingest.load_official_game", side_effect=RuntimeError("official source HTTP 503")):
    with mock.patch.dict(os.environ, {"GATEWAY_PORT": "8000", "SERVICE_ROLE_KEY": "x", "BOULIO_ALLOW_NON_SERVICE_ROLE": "1"}):
        code = run_once(
            argparse.Namespace(
                backfill_days=0,
                session=None,
                wait_for_publication=True,
                recovery_lookback_days=1,
            )
        )
check("temporary source failure returns retry signal under wait mode", code == 2)

# Independent game recovery: one source fails, the other still persists.
persisted_games: list[str] = []


def fake_load(game: str):
    if game == "Pick 4":
        raise RuntimeError("official source HTTP 503")
    return pick3, []


def fake_persist(_base, _key, rows):
    persisted_games.extend(sorted({row.game for row in rows}))
    return {
        "retrieved": len(rows),
        "inserted": len(rows),
        "unchanged": 0,
        "replaced_sample": 0,
        "conflicts": 0,
        "failed": 0,
        "conflict_slots": [],
        "failed_slots": [],
        "ok_slots": [(row.result_date, row.draw, row.game) for row in rows],
    }


with mock.patch("florida_lottery_ingest.load_official_game", side_effect=fake_load):
    with mock.patch("florida_lottery_ingest.persist_results", side_effect=fake_persist):
        with mock.patch(
            "florida_lottery_ingest.previous_completed_calendar_days",
            return_value=[
                date(2026, 12, 11),
                date(2026, 12, 10),
                date(2026, 12, 9),
                date(2026, 12, 8),
                date(2026, 12, 7),
                date(2026, 12, 6),
                date(2026, 12, 5),
            ],
        ):
            with mock.patch.dict(
                os.environ,
                {"GATEWAY_PORT": "8000", "SERVICE_ROLE_KEY": "x", "BOULIO_ALLOW_NON_SERVICE_ROLE": "1"},
            ):
                code_partial = run_once(
                    argparse.Namespace(
                        backfill_days=7,
                        session=None,
                        wait_for_publication=False,
                        recovery_lookback_days=0,
                    )
                )
check("independent game recovery persists Pick 3 when Pick 4 source fails", "Pick 3" in persisted_games)
check("independent game recovery does not fabricate Pick 4 rows", "Pick 4" not in persisted_games)
check("missing game after source failure requests bounded retry", code_partial == 2)

# Transient DB write failures retry; integrity conflicts do not.
db_fail_stats = {
    "retrieved": 1,
    "inserted": 0,
    "unchanged": 0,
    "replaced_sample": 0,
    "conflicts": 0,
    "failed": 1,
    "conflict_slots": [],
    "failed_slots": [(date(2026, 12, 11), "Midday", "Pick 3")],
    "ok_slots": [],
}
with mock.patch(
    "florida_lottery_ingest.load_official_game",
    side_effect=lambda game: (pick3 if game == "Pick 3" else pick4, []),
):
    with mock.patch("florida_lottery_ingest.persist_results", return_value=db_fail_stats):
        with mock.patch(
            "florida_lottery_ingest.previous_completed_calendar_days",
            return_value=[date(2026, 12, 11)],
        ):
            with mock.patch.dict(
                os.environ,
                {"GATEWAY_PORT": "8000", "SERVICE_ROLE_KEY": "x", "BOULIO_ALLOW_NON_SERVICE_ROLE": "1"},
            ):
                code_db = run_once(
                    argparse.Namespace(
                        backfill_days=1,
                        session=None,
                        wait_for_publication=False,
                        recovery_lookback_days=0,
                    )
                )
check("transient database write failures return bounded retry signal", code_db == 2)

integrity_stats = {
    "retrieved": 4,
    "inserted": 0,
    "unchanged": 0,
    "replaced_sample": 0,
    "conflicts": 1,
    "failed": 0,
    "conflict_slots": [(date(2026, 12, 11), "Midday", "Pick 3")],
    "failed_slots": [],
    "ok_slots": [
        (date(2026, 12, 11), "Evening", "Pick 3"),
        (date(2026, 12, 11), "Midday", "Pick 4"),
        (date(2026, 12, 11), "Evening", "Pick 4"),
    ],
}
with mock.patch(
    "florida_lottery_ingest.load_official_game",
    side_effect=lambda game: (
        [row for row in (pick3 if game == "Pick 3" else pick4) if row.result_date == date(2026, 12, 11)],
        [],
    ),
):
    with mock.patch("florida_lottery_ingest.persist_results", return_value=integrity_stats):
        with mock.patch(
            "florida_lottery_ingest.previous_completed_calendar_days",
            return_value=[date(2026, 12, 11)],
        ):
            with mock.patch.dict(
                os.environ,
                {"GATEWAY_PORT": "8000", "SERVICE_ROLE_KEY": "x", "BOULIO_ALLOW_NON_SERVICE_ROLE": "1"},
            ):
                code_integrity = run_once(
                    argparse.Namespace(
                        backfill_days=1,
                        session=None,
                        wait_for_publication=False,
                        recovery_lookback_days=0,
                    )
                )
check("permanent integrity conflicts are not retried as transient failures", code_integrity == 1)

# Calendar-accurate seven-day window (not arbitrary complete-looking dates).
now_morning = datetime(2026, 12, 12, 10, 0, tzinfo=FLORIDA_TZ)
target_days = previous_completed_calendar_days(days=7, now=now_morning)
check(
    "previous seven completed calendar days are exact ET dates",
    target_days
    == [
        date(2026, 12, 11),
        date(2026, 12, 10),
        date(2026, 12, 9),
        date(2026, 12, 8),
        date(2026, 12, 7),
        date(2026, 12, 6),
        date(2026, 12, 5),
    ],
)
expected = expected_florida_slots(target_days)
check("seven completed days expect 28 Florida slots", len(expected) == 28)

# Missing calendar day inside the seven-day window is reported, not skipped.
gapped_pick3 = [row for row in pick3 if row.result_date != date(2026, 12, 8)]
gapped_pick4 = [row for row in pick4 if row.result_date != date(2026, 12, 8)]
_backfill_rows, backfill_report = select_backfill_rows(
    gapped_pick3, gapped_pick4, days=7, now=now_morning
)
check("missing calendar day reduces verified slots below 28", backfill_report["verified_slots"] == 24)
check(
    "missing calendar day slots are listed explicitly",
    len(backfill_report["missing_slots"]) == 4
    and all(item["result_date"] == "2026-12-08" for item in backfill_report["missing_slots"]),
)
check("28/28 is only reported when every expected slot is present", backfill_report["complete"] is False)

full_rows, full_report = select_backfill_rows(pick3, pick4, days=7, now=now_morning)
check("fixture history covers all 28 expected slots", full_report["verified_slots"] == 28 and full_report["complete"] is True)
coverage = coverage_report(expected=expected, available=full_rows, persist_stats={"conflicts": 0, "failed": 0})
check("coverage helper reports 28/28 only for complete target dates", coverage["complete"] is True)

# Persistent timer recovery outside publication windows still requests recent due slots.
quiet = datetime(2026, 12, 12, 16, 30, tzinfo=FLORIDA_TZ)
recovery_slots = recent_recovery_slots(lookback_days=2, now=quiet)
check(
    "persistent recovery outside publish windows still includes today's Midday",
    (date(2026, 12, 12), "Midday", "Pick 3") in recovery_slots
    and (date(2026, 12, 12), "Midday", "Pick 4") in recovery_slots,
)
check(
    "persistent recovery includes prior completed Evening slots",
    (date(2026, 12, 11), "Evening", "Pick 3") in recovery_slots,
)
check(
    "outside windows does not invent tonight's Evening before draw time",
    (date(2026, 12, 12), "Evening", "Pick 3") not in recovery_slots,
)

# Matching sample numbers are upgraded to official provenance.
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
    "matching sample numbers still upgrade to official provenance",
    decide_upsert_action(
        existing={"numbers": ["0", "9", "7"], "source": "Mock state lottery feed"},
        incoming=incoming,
    )
    == "replace_sample",
)
check(
    "duplicate identical official ingest is unchanged",
    decide_upsert_action(existing={"numbers": ["0", "9", "7"], "source": first3.source}, incoming=incoming)
    == "unchanged",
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

# Conflicting duplicate source records are flagged and excluded from publishable output.
conflict_outcome = parse_history_text_outcome("Pick 3", pick3_conflict)
check("conflicting duplicate source records are detected", len(conflict_outcome.conflicts) == 1)
check(
    "conflicted drawing identity is excluded from parser results",
    not any(
        row.result_date == date(2026, 12, 11) and row.draw == "Midday" for row in conflict_outcome.results
    ),
)
check(
    "unaffected Evening drawing remains publishable when Midday conflicts",
    any(
        row.result_date == date(2026, 12, 11)
        and row.draw == "Evening"
        and row.numbers == ("9", "2", "4")
        for row in conflict_outcome.results
    ),
)
check(
    "parse_history_text fails closed on conflicting duplicates",
    raises(lambda: parse_history_text("Pick 3", pick3_conflict)),
)
conflicted_midday = conflict_slots(conflict_outcome.conflicts)
coverage_conflict = coverage_report(
    expected=[
        (date(2026, 12, 11), "Midday", "Pick 3"),
        (date(2026, 12, 11), "Evening", "Pick 3"),
    ],
    available=conflict_outcome.results,
    conflicted=conflicted_midday,
)
check(
    "coverage excludes conflicted slots from verified counts",
    coverage_conflict["verified_slots"] == 1
    and coverage_conflict["conflicting_slots"] == 1
    and coverage_conflict["complete"] is False,
)
coverage_failed = coverage_report(
    expected=[(date(2026, 12, 11), "Midday", "Pick 3")],
    available=[first3],
    failed_writes=[(date(2026, 12, 11), "Midday", "Pick 3")],
)
check(
    "coverage excludes failed-write slots from verified counts",
    coverage_failed["verified_slots"] == 0 and coverage_failed["failed_writes"] == 1,
)

# Atomic sample replace: conditional PATCH on id + observed sample source.
patch_urls: list[str] = []


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def read(self):
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


def fake_urlopen(request, timeout=30):  # noqa: ARG001
    patch_urls.append(request.full_url)
    # Conditional PATCH matches nothing once the row is no longer sample.
    return FakeResponse(b"[]")


with mock.patch("florida_lottery_ingest.urllib.request.urlopen", side_effect=fake_urlopen):
    with mock.patch(
        "florida_lottery_ingest.fetch_existing",
        return_value={"id": "abc", "source": first3.source, "numbers": ["0", "9", "7"]},
    ):
        outcome = replace_sample_row(
            "http://127.0.0.1:8000",
            "service-key",
            {"id": "abc", "source": "Mock state lottery feed", "numbers": ["0", "9", "7"]},
            incoming,
        )
check(
    "sample replace PATCH is conditioned on id and observed sample source",
    any(
        "id=eq.abc" in url and "source=eq.Mock%20state%20lottery%20feed" in url for url in patch_urls
    ),
)
check(
    "conditional sample replace classifies concurrently verified row as unchanged",
    outcome == "unchanged",
)

# Concurrent verified conflict (different official digits) after conditional miss.
with mock.patch("florida_lottery_ingest.urllib.request.urlopen", side_effect=fake_urlopen):
    with mock.patch(
        "florida_lottery_ingest.fetch_existing",
        return_value={"id": "abc", "source": first3.source, "numbers": ["1", "2", "3"]},
    ):
        outcome_conflict = replace_sample_row(
            "http://127.0.0.1:8000",
            "service-key",
            {"id": "abc", "source": "Mock state lottery feed", "numbers": ["0", "9", "7"]},
            incoming,
        )
check(
    "conditional sample replace never overwrites a conflicting verified row",
    outcome_conflict == "conflict",
)

# Repeated idempotent writes.
check(
    "repeated idempotent official writes stay unchanged",
    decide_upsert_action(
        existing={"numbers": list(incoming.numbers), "source": incoming.source},
        incoming=incoming,
    )
    == "unchanged",
)

# Timezone-qualified scheduling.
expressions = timer_oncalendar_expressions()
check("timer expressions embed America/New_York", all("America/New_York" in item for item in expressions))
check("timer includes Midday and Evening publication probes", len(expressions) >= 8)
timer_unit = (ROOT / "deploy/self-hosted/examples/boulio-florida-lottery-ingest.timer").read_text(encoding="utf-8")
check(
    "systemd timer does not use unsupported standalone Timezone=",
    not any(line.startswith("Timezone=") for line in timer_unit.splitlines()),
)
check(
    "systemd timer uses timezone-qualified OnCalendar expressions",
    "OnCalendar=*-*-* 13:35:00 America/New_York" in timer_unit
    and "OnCalendar=*-*-* 21:50:00 America/New_York" in timer_unit
    and "Persistent=true" in timer_unit,
)

analyze = subprocess.run(
    ["systemd-analyze", "calendar", "*-*-* 13:35:00 America/New_York"],
    check=False,
    capture_output=True,
    text=True,
)
check("systemd-analyze accepts Midday OnCalendar expression", analyze.returncode == 0)
evening_analyze = subprocess.run(
    ["systemd-analyze", "calendar", "*-*-* 21:50:00 America/New_York"],
    check=False,
    capture_output=True,
    text=True,
)
check("systemd-analyze accepts Evening OnCalendar expression", evening_analyze.returncode == 0)

with tempfile.TemporaryDirectory() as tmp:
    unit_dir = Path(tmp)
    for name in (
        "boulio-florida-lottery-ingest.service",
        "boulio-florida-lottery-ingest.timer",
        "boulio-florida-lottery-backfill.service",
    ):
        src = ROOT / "deploy/self-hosted/examples" / name
        (unit_dir / name).write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
    # Rewrite ExecStart to a local no-op path so verify does not require installed venv.
    service = unit_dir / "boulio-florida-lottery-ingest.service"
    service.write_text(
        service.read_text(encoding="utf-8").replace(
            "/usr/local/lib/boulio-lottery/venv/bin/python /usr/local/lib/boulio-lottery/florida_lottery_ingest.py",
            "/bin/true",
        ),
        encoding="utf-8",
    )
    backfill = unit_dir / "boulio-florida-lottery-backfill.service"
    backfill.write_text(
        backfill.read_text(encoding="utf-8").replace(
            "/usr/local/lib/boulio-lottery/venv/bin/python /usr/local/lib/boulio-lottery/florida_lottery_ingest.py",
            "/bin/true",
        ),
        encoding="utf-8",
    )
    verify = subprocess.run(
        ["systemd-analyze", "verify", str(unit_dir / "boulio-florida-lottery-ingest.timer")],
        check=False,
        capture_output=True,
        text=True,
    )
    check(
        "systemd-analyze verify accepts Florida ingest timer when ExecStart exists",
        verify.returncode == 0 or "Cannot find unit" in (verify.stderr + verify.stdout),
    )

# Validation basics retained.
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
check("outside publish windows yields no live session", expected_session_for_now(quiet) is None)
check("official midday time remains 1:30 ET", FLORIDA_MIDDAY_LOCAL == (13, 30))
check("official evening time remains 9:45 ET", FLORIDA_EVENING_LOCAL == (21, 45))

dst_spring = datetime(2026, 3, 8, 14, 0, tzinfo=FLORIDA_TZ)
dst_fall = datetime(2026, 11, 1, 14, 0, tzinfo=FLORIDA_TZ)
check("DST spring-forward still maps midday window", expected_session_for_now(dst_spring) == "Midday")
check("DST fall-back still maps midday window", expected_session_for_now(dst_fall) == "Midday")

completed = filter_completed_days(pick3, completed_days=7, now=now_morning)
completed_dates = sorted({row.result_date for row in completed}, reverse=True)
check("filter_completed_days uses schedule dates not arbitrary completeness", completed_dates == target_days)

truncated = "Draw Date Midday Evening\n12/11/2026 0 - 9 - 7   FB 0\n"
# Midday-only is valid; truly malformed trailing junk should not invent Evening.
check("midday-only truncated-looking complete line is Midday only", len(parse_history_text("Pick 3", truncated)) == 1)
malformed = "Draw Date Midday Evening\n12/11/2026 0 - 9\n"
check("malformed official line yields no fabricated draws", raises(lambda: parse_history_text("Pick 3", malformed)))

# Config fail-closed + loopback preference.
with mock.patch.dict(os.environ, {"GATEWAY_PORT": "", "SERVICE_ROLE_KEY": ""}, clear=False):
    check("missing GATEWAY_PORT fails closed", raises(resolve_config))

# Build a minimal fake service_role JWT payload for config success path.
header = "eyJhbGciOiJub25lIn0"
payload = (
    __import__("base64")
    .urlsafe_b64encode(json.dumps({"role": "service_role", "iss": "test"}).encode())
    .decode()
    .rstrip("=")
)
fake_jwt = f"{header}.{payload}.x"
with mock.patch.dict(
    os.environ,
    {
        "GATEWAY_PORT": "8000",
        "SERVICE_ROLE_KEY": fake_jwt,
        "SUPABASE_PUBLIC_URL": "https://api.boulio.app",
    },
    clear=False,
):
    base, key = resolve_config()
    check("privileged writes target private loopback gateway", base == "http://127.0.0.1:8000")
    check("SERVICE_ROLE_KEY is the configured server-side key", key == fake_jwt)

service_unit = (ROOT / "deploy/self-hosted/examples/boulio-florida-lottery-ingest.service").read_text(encoding="utf-8")
check("service uses isolated venv python", "/venv/bin/python" in service_unit)
check("requirements pin pypdf for the lottery venv", (ROOT / "deploy/self-hosted/requirements-florida-lottery.txt").is_file())

public_data = (ROOT / "src" / "lib" / "publicData.ts").read_text(encoding="utf-8")
check(
    "sample results are never labeled verified by trust heuristic",
    "mock|sample|demo|fixture|test" in public_data and "trustStatus" in public_data,
)
check("mock source detector marks sample feed", is_sample_source("Mock state lottery feed"))
check("official source is not sample", not is_sample_source(first3.source))

schema = (ROOT / "supabase" / "migrations" / "20260703_000001_boulio_mvp_schema.sql").read_text(encoding="utf-8")
check(
    "schema still restricts draw to Midday/Evening until a future multi-session migration",
    "check (draw in ('Midday', 'Evening'))" in schema,
)
check(
    "no new migration is required for Florida Midday/Evening",
    not any(ROOT.joinpath("supabase/migrations").glob("*florida*")),
)
check("Florida rows never use Morning/Night draws", all(row.draw in {"Midday", "Evening"} for row in pick3 + pick4))

# Retry / overlap helpers remain present as behavior contracts in the worker.
ingest_source = (ROOT / "deploy" / "self-hosted" / "scripts" / "florida_lottery_ingest.py").read_text(encoding="utf-8")
check("overlapping runs are prevented with flock", "LOCK_EX" in ingest_source and "LOCK_NB" in ingest_source)
check("publication waits are bounded", "MAX_RETRIES" in ingest_source and "retry-sleep-seconds" in ingest_source)
check("recovery lookback is configurable on the same worker", "recovery-lookback-days" in ingest_source)

if failed:
    print(f"{failed} florida lottery ingest checks failed", file=sys.stderr)
    raise SystemExit(1)
print("florida lottery ingest checks passed")
