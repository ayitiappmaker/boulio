#!/usr/bin/env python3
"""Official Florida Lottery Pick 3 / Pick 4 ingest for Contabo.

Fetches official session-labeled history PDFs from files.floridalottery.com,
normalizes Midday and Evening results independently into public.lottery_results,
and upserts idempotently with the existing unique (state, game, draw, result_date)
key.

Privileged writes go to the private Contabo loopback gateway
(http://127.0.0.1:$GATEWAY_PORT) using SERVICE_ROLE_KEY. Public clients stay
read-only through the public API.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

from florida_lottery_parse import (
    FLORIDA_GAMES,
    FLORIDA_TZ,
    FloridaDrawResult,
    OFFICIAL_PICK3_URL,
    OFFICIAL_PICK4_URL,
    ParseConflict,
    conflict_slots,
    coverage_report,
    decide_upsert_action,
    expected_florida_slots,
    expected_session_for_now,
    is_sample_source,
    parse_session_labeled_pdf,
    previous_completed_calendar_days,
    recent_recovery_slots,
)

USER_AGENT = "BoulioLotteryIngest/0.1 (+https://boulio.app; official-florida-results)"
DEFAULT_LOCK = "/run/boulio-florida-lottery-ingest.lock"
MAX_RETRIES = 6
RETRY_SLEEP_SECONDS = 30
DEFAULT_RECOVERY_LOOKBACK_DAYS = 3


def log(message: str) -> None:
    stamp = datetime.now(FLORIDA_TZ).isoformat(timespec="seconds")
    print(f"[florida-lottery-ingest] {stamp} {message}", flush=True)


def load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("'").strip('"')
        os.environ.setdefault(key, value)


def _jwt_role_hint(token: str) -> str:
    try:
        import base64

        parts = token.split(".")
        if len(parts) < 2:
            return ""
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        return str(payload.get("role") or "")
    except Exception:
        return ""


def resolve_config() -> tuple[str, str]:
    """Resolve loopback gateway URL + service-role key. Fail closed."""
    deploy_root = Path(os.environ.get("BOULIO_DEPLOY_ROOT", "")).expanduser()
    if deploy_root.is_dir():
        load_env_file(deploy_root / ".env")

    gateway_port = (os.environ.get("GATEWAY_PORT") or "").strip()
    service_key = (os.environ.get("SERVICE_ROLE_KEY") or "").strip()

    if not gateway_port.isdigit():
        raise SystemExit(
            "GATEWAY_PORT is required and must be numeric for private loopback writes "
            "(Contabo gateway publishes 127.0.0.1:${GATEWAY_PORT})."
        )
    if not service_key:
        raise SystemExit("SERVICE_ROLE_KEY is required server-side for lottery ingest writes.")

    role = _jwt_role_hint(service_key)
    allow_non_service = os.environ.get("BOULIO_ALLOW_NON_SERVICE_ROLE") == "1"
    if role != "service_role" and not allow_non_service:
        raise SystemExit("SERVICE_ROLE_KEY must be a service_role JWT; refusing privileged writes.")

    # Never send the service-role credential through the public Cloudflare URL.
    public_url = (os.environ.get("SUPABASE_PUBLIC_URL") or "").rstrip("/")
    if public_url and not public_url.startswith(("http://127.0.0.1", "http://localhost", "http://[::1]")):
        log(
            "using private loopback gateway for privileged writes; "
            "ignoring non-loopback SUPABASE_PUBLIC_URL"
        )

    base = f"http://127.0.0.1:{gateway_port}"
    return base, service_key


def acquire_lock(path: str):
    lock_path = Path(path)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fh = open(lock_path, "a+", encoding="utf-8")
    try:
        import fcntl

        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        fh.close()
        raise SystemExit(f"another ingest run holds {path}") from exc
    fh.seek(0)
    fh.truncate()
    fh.write(str(os.getpid()))
    fh.flush()
    return fh


def fetch_pdf_bytes(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/pdf"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read()
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"official source HTTP {exc.code} for {url}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"official source unavailable for {url}: {exc.reason}") from exc
    if not data:
        raise RuntimeError(f"empty official PDF from {url}")
    if not data.startswith(b"%PDF"):
        raise RuntimeError(f"official source did not return a PDF for {url}")
    return data


def service_headers(service_role_key: str) -> dict[str, str]:
    return {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }


def fetch_existing(
    base_url: str,
    service_role_key: str,
    *,
    game: str,
    draw: str,
    result_date: date,
) -> dict[str, object] | None:
    query = (
        f"{base_url}/rest/v1/lottery_results"
        f"?state=eq.Florida&game=eq.{urllib.parse.quote(game)}"
        f"&draw=eq.{draw}&result_date=eq.{result_date.isoformat()}"
        f"&select=id,state,game,draw,result_date,numbers,source,created_at&limit=1"
    )
    request = urllib.request.Request(query, headers=service_headers(service_role_key))
    with urllib.request.urlopen(request, timeout=30) as response:
        rows = json.loads(response.read().decode("utf-8"))
    if not isinstance(rows, list) or not rows:
        return None
    return rows[0]


def insert_row(base_url: str, service_role_key: str, row: FloridaDrawResult) -> None:
    request = urllib.request.Request(
        f"{base_url}/rest/v1/lottery_results",
        data=json.dumps(row.as_row()).encode("utf-8"),
        headers={**service_headers(service_role_key), "Prefer": "return=minimal"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        response.read()


def _classify_after_failed_sample_patch(
    base_url: str,
    service_role_key: str,
    row: FloridaDrawResult,
) -> str:
    """Reread after a conditional sample PATCH miss; never overwrite blindly."""
    refreshed = fetch_existing(
        base_url,
        service_role_key,
        game=row.game,
        draw=row.draw,
        result_date=row.result_date,
    )
    if refreshed is None:
        insert_row(base_url, service_role_key, row)
        return "inserted"
    action = decide_upsert_action(existing=refreshed, incoming=row)
    if action == "unchanged":
        return "unchanged"
    return "conflict"


def replace_sample_row(
    base_url: str,
    service_role_key: str,
    existing: dict[str, object],
    row: FloridaDrawResult,
) -> str:
    """Replace a sample row with official data using a conditional PATCH.

    PATCH matches both the row id and the previously observed sample source so a
    concurrently verified official row cannot be overwritten. Updates created_at
    so the existing timestamp field reflects official ingestion time.
    """
    existing_id = str(existing["id"])
    observed_source = str(existing.get("source") or "")
    if not is_sample_source(observed_source):
        return _classify_after_failed_sample_patch(base_url, service_role_key, row)

    payload = {
        "numbers": list(row.numbers),
        "source": row.source,
        # Reuse created_at as the only available ingestion timestamp field.
        "created_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    query = (
        f"{base_url}/rest/v1/lottery_results"
        f"?id=eq.{urllib.parse.quote(existing_id)}"
        f"&source=eq.{urllib.parse.quote(observed_source)}"
    )
    request = urllib.request.Request(
        query,
        data=json.dumps(payload).encode("utf-8"),
        headers={**service_headers(service_role_key), "Prefer": "return=representation"},
        method="PATCH",
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        body = response.read().decode("utf-8")
    updated = json.loads(body) if body else []
    if not updated:
        return _classify_after_failed_sample_patch(base_url, service_role_key, row)
    updated_source = str((updated[0] or {}).get("source") or "")
    if is_sample_source(updated_source):
        raise RuntimeError("sample replace did not persist official source")
    return "replaced_sample"


def persist_results(
    base_url: str,
    service_role_key: str,
    rows: list[FloridaDrawResult],
) -> dict[str, object]:
    stats: dict[str, object] = {
        "retrieved": len(rows),
        "inserted": 0,
        "unchanged": 0,
        "replaced_sample": 0,
        "conflicts": 0,
        "failed": 0,
        "conflict_slots": [],
        "failed_slots": [],
        "ok_slots": [],
    }
    conflict_slots_list: list[tuple[date, str, str]] = []
    failed_slots_list: list[tuple[date, str, str]] = []
    ok_slots_list: list[tuple[date, str, str]] = []

    for row in rows:
        slot = (row.result_date, row.draw, row.game)
        try:
            existing = fetch_existing(
                base_url,
                service_role_key,
                game=row.game,
                draw=row.draw,
                result_date=row.result_date,
            )
            action = decide_upsert_action(existing=existing, incoming=row)
            if action == "insert":
                insert_row(base_url, service_role_key, row)
                stats["inserted"] = int(stats["inserted"]) + 1
                ok_slots_list.append(slot)
                log(
                    f"inserted Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                    f"numbers={''.join(row.numbers)} fireball={row.fireball}"
                )
            elif action == "unchanged":
                stats["unchanged"] = int(stats["unchanged"]) + 1
                ok_slots_list.append(slot)
            elif action == "replace_sample":
                assert existing is not None
                outcome = replace_sample_row(base_url, service_role_key, existing, row)
                if outcome == "replaced_sample":
                    stats["replaced_sample"] = int(stats["replaced_sample"]) + 1
                    ok_slots_list.append(slot)
                    log(
                        f"replaced_sample Florida {row.game} {row.draw} "
                        f"{row.result_date.isoformat()} numbers={''.join(row.numbers)}"
                    )
                elif outcome == "inserted":
                    stats["inserted"] = int(stats["inserted"]) + 1
                    ok_slots_list.append(slot)
                    log(
                        f"inserted Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                        f"numbers={''.join(row.numbers)} fireball={row.fireball}"
                    )
                elif outcome == "unchanged":
                    stats["unchanged"] = int(stats["unchanged"]) + 1
                    ok_slots_list.append(slot)
                else:
                    stats["conflicts"] = int(stats["conflicts"]) + 1
                    conflict_slots_list.append(slot)
                    log(
                        f"conflict Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                        f"(sample replace aborted; row is no longer sample)"
                    )
            else:
                stats["conflicts"] = int(stats["conflicts"]) + 1
                conflict_slots_list.append(slot)
                log(
                    f"conflict Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                    f"existing={''.join(str(v) for v in (existing or {}).get('numbers') or [])} "
                    f"incoming={''.join(row.numbers)} (left unchanged)"
                )
        except Exception as exc:  # noqa: BLE001 — per-row isolation / transient DB failures
            stats["failed"] = int(stats["failed"]) + 1
            failed_slots_list.append(slot)
            log(f"failed Florida {row.game} {row.draw} {row.result_date.isoformat()}: {exc}")

    stats["conflict_slots"] = conflict_slots_list
    stats["failed_slots"] = failed_slots_list
    stats["ok_slots"] = ok_slots_list
    return stats


def load_official_game(game: str) -> tuple[list[FloridaDrawResult], list[ParseConflict]]:
    url = OFFICIAL_PICK3_URL if game == "Pick 3" else OFFICIAL_PICK4_URL
    log(f"fetching {game} from official session-labeled PDF")
    outcome = parse_session_labeled_pdf(game, fetch_pdf_bytes(url))
    if outcome.conflicts:
        for conflict in outcome.conflicts:
            log(
                f"source_conflict {conflict.game} {conflict.draw} "
                f"{conflict.result_date.isoformat()} "
                f"{''.join(conflict.first)}!={''.join(conflict.second)} "
                f"(excluded from persistence)"
            )
    return outcome.results, outcome.conflicts


def load_official_game_safe(
    game: str,
) -> tuple[list[FloridaDrawResult], list[ParseConflict], Exception | None]:
    """Load one game independently so the other game can still persist."""
    try:
        results, conflicts = load_official_game(game)
        return results, conflicts, None
    except Exception as exc:  # noqa: BLE001
        log(f"source_failure {game}: {exc}")
        return [], [], exc


def index_results(rows: list[FloridaDrawResult]) -> dict[tuple[date, str, str], FloridaDrawResult]:
    return {(row.result_date, row.draw, row.game): row for row in rows}


def select_rows_for_slots(
    available: dict[tuple[date, str, str], FloridaDrawResult],
    slots: list[tuple[date, str, str]],
) -> tuple[list[FloridaDrawResult], list[tuple[date, str, str]]]:
    selected: list[FloridaDrawResult] = []
    missing: list[tuple[date, str, str]] = []
    for slot in slots:
        row = available.get(slot)
        if row is None:
            missing.append(slot)
        else:
            selected.append(row)
    return selected, missing


def session_completeness(
    available: dict[tuple[date, str, str], FloridaDrawResult],
    *,
    day: date,
    draw: str,
) -> dict[str, object]:
    present = [game for game in FLORIDA_GAMES if (day, draw, game) in available]
    return {
        "result_date": day.isoformat(),
        "draw": draw,
        "games_present": present,
        "complete": present == list(FLORIDA_GAMES),
    }


def select_live_and_recovery_rows(
    pick3: list[FloridaDrawResult],
    pick4: list[FloridaDrawResult],
    *,
    session: str | None,
    now: datetime,
    lookback_days: int,
) -> tuple[list[FloridaDrawResult], dict[str, object]]:
    available = index_results(pick3 + pick4)
    slots = recent_recovery_slots(lookback_days=lookback_days, now=now)
    if session:
        today = now.astimezone(FLORIDA_TZ).date()
        forced = [(today, session, game) for game in FLORIDA_GAMES]
        for slot in forced:
            if slot not in slots:
                slots.append(slot)

    selected, missing = select_rows_for_slots(available, slots)
    sessions = sorted({(day, draw) for day, draw, _game in slots})
    completeness = [
        session_completeness(available, day=day, draw=draw) for day, draw in sessions
    ]
    incomplete = [item for item in completeness if not item["complete"]]
    meta = {
        "slots_requested": len(slots),
        "slots_available": len(selected),
        "missing": [
            {"result_date": day.isoformat(), "draw": draw, "game": game}
            for day, draw, game in missing
        ],
        "incomplete_sessions": incomplete,
        "publish_window_session": session or expected_session_for_now(now),
    }
    if missing:
        log(
            "awaiting_or_missing "
            + ", ".join(f"{m['result_date']} {m['draw']} {m['game']}" for m in meta["missing"][:12])
        )
    for item in incomplete:
        log(
            f"session_incomplete {item['result_date']} {item['draw']} "
            f"games_present={item['games_present']}"
        )
    return selected, meta


def select_backfill_rows(
    pick3: list[FloridaDrawResult],
    pick4: list[FloridaDrawResult],
    *,
    days: int,
    now: datetime,
    conflicted: list[tuple[date, str, str]] | None = None,
) -> tuple[list[FloridaDrawResult], dict[str, object]]:
    target_days = previous_completed_calendar_days(days=days, now=now)
    expected = expected_florida_slots(target_days)
    available = index_results(pick3 + pick4)
    selected, missing = select_rows_for_slots(available, expected)
    report = coverage_report(
        expected=expected,
        available=selected,
        conflicted=conflicted,
    )
    log(
        "backfill_target "
        f"days={[d.isoformat() for d in target_days]} "
        f"expected={report['expected_slots']} "
        f"verified={report['verified_slots']} "
        f"missing={len(report['missing_slots'])} "
        f"conflicting={report['conflicting_slots']}"
    )
    if report["missing_slots"]:
        log(
            "backfill_missing "
            + ", ".join(
                f"{m['result_date']} {m['draw']} {m['game']}"
                for m in report["missing_slots"][:16]
            )
        )
    return selected, report


def run_once(args: argparse.Namespace) -> int:
    """Run one ingest pass.

    Return codes:
      0 = all expected slots resolved with no integrity issues
      1 = permanent integrity failure and/or unresolved expected slots
      2 = transient failure worth bounded retry (missing game source / DB write)
    """
    base_url, service_key = resolve_config()
    now = datetime.now(FLORIDA_TZ)

    pick3, conflicts3, error3 = load_official_game_safe("Pick 3")
    pick4, conflicts4, error4 = load_official_game_safe("Pick 4")
    source_conflicts = conflicts3 + conflicts4
    conflicted = conflict_slots(source_conflicts)
    source_errors = {
        game: err
        for game, err in (("Pick 3", error3), ("Pick 4", error4))
        if err is not None
    }

    if error3 and error4 and not pick3 and not pick4:
        log("source_failure: both Pick 3 and Pick 4 unavailable")
        return 2

    if args.backfill_days:
        rows, report = select_backfill_rows(
            pick3,
            pick4,
            days=args.backfill_days,
            now=now,
            conflicted=conflicted,
        )
        expected = expected_florida_slots(
            previous_completed_calendar_days(days=args.backfill_days, now=now)
        )
    else:
        rows, meta = select_live_and_recovery_rows(
            pick3,
            pick4,
            session=args.session,
            now=now,
            lookback_days=args.recovery_lookback_days,
        )
        report = meta
        expected = [
            (date.fromisoformat(item["result_date"]), item["draw"], item["game"])
            for item in (meta.get("missing") or [])
        ]
        # Reconstruct full requested slot list from selected + missing.
        expected = [(row.result_date, row.draw, row.game) for row in rows] + [
            (date.fromisoformat(item["result_date"]), item["draw"], item["game"])
            for item in (meta.get("missing") or [])
        ]

    # Never persist conflicted identities (parser already excluded them from results).
    rows = [
        row
        for row in rows
        if (row.result_date, row.draw, row.game) not in set(conflicted)
    ]

    try:
        stats = persist_results(base_url, service_key, rows)
    except Exception as exc:  # noqa: BLE001
        log(f"database_failure: {exc}")
        return 2

    final_report = coverage_report(
        expected=expected,
        available=[
            row
            for row in rows
            if (row.result_date, row.draw, row.game) in set(stats.get("ok_slots") or [])
        ],
        persist_stats=stats,
        conflicted=conflicted + list(stats.get("conflict_slots") or []),
        failed_writes=list(stats.get("failed_slots") or []),
    )
    if args.backfill_days:
        log(
            "backfill_coverage "
            + " ".join(
                f"{key}={final_report[key]}"
                for key in (
                    "expected_slots",
                    "verified_slots",
                    "conflicting_slots",
                    "failed_writes",
                    "complete",
                )
            )
        )
        report = final_report

    log(
        "run_complete "
        f"retrieved={stats['retrieved']} inserted={stats['inserted']} "
        f"unchanged={stats['unchanged']} replaced_sample={stats['replaced_sample']} "
        f"conflicts={stats['conflicts']} failed={stats['failed']} "
        f"source_conflicts={len(source_conflicts)} "
        f"source_errors={sorted(source_errors)}"
    )

    integrity_issues = bool(source_conflicts) or int(stats["conflicts"]) > 0
    transient_db = int(stats["failed"]) > 0
    missing = final_report.get("missing_slots") or report.get("missing") or []
    missing_from_source_error = any(
        (isinstance(item, dict) and item.get("game") in source_errors)
        or (isinstance(item, tuple) and item[2] in source_errors)
        for item in missing
    )

    publish_session = report.get("publish_window_session") if not args.backfill_days else None
    waiting_publication = False
    if args.wait_for_publication and publish_session and not args.backfill_days:
        today = now.astimezone(FLORIDA_TZ).date().isoformat()
        waiting_publication = any(
            (
                isinstance(item, dict)
                and item.get("result_date") == today
                and item.get("draw") == publish_session
            )
            for item in missing
        )

    unresolved = bool(missing) or not final_report.get("complete", len(missing) == 0)

    # Transient retries: missing game after source failure, publication wait, DB writes.
    if transient_db or missing_from_source_error or waiting_publication:
        return 2

    # Permanent integrity conflicts are not retried as transient failures.
    if integrity_issues:
        return 1

    # Do not report full success while expected slots remain unresolved.
    if unresolved:
        return 1

    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backfill-days", type=int, default=0, help="Upsert previous N completed Florida calendar days")
    parser.add_argument("--session", choices=["Midday", "Evening"], default=None)
    parser.add_argument("--wait-for-publication", action="store_true")
    parser.add_argument("--retries", type=int, default=MAX_RETRIES)
    parser.add_argument("--retry-sleep-seconds", type=int, default=RETRY_SLEEP_SECONDS)
    parser.add_argument(
        "--recovery-lookback-days",
        type=int,
        default=DEFAULT_RECOVERY_LOOKBACK_DAYS,
        help="Also recover missing due slots within this many past calendar days",
    )
    parser.add_argument("--lock-file", default=os.environ.get("BOULIO_LOTTERY_INGEST_LOCK", DEFAULT_LOCK))
    parser.add_argument("--dry-parse-only", action="store_true", help="Fetch/parse only; no database writes")
    args = parser.parse_args(argv)

    lock = acquire_lock(args.lock_file)
    try:
        if args.dry_parse_only:
            pick3, c3, e3 = load_official_game_safe("Pick 3")
            pick4, c4, e4 = load_official_game_safe("Pick 4")
            log(
                f"parsed pick3={len(pick3)} pick4={len(pick4)} "
                f"source_conflicts={len(c3)+len(c4)} "
                f"source_errors={[g for g,e in (('Pick 3',e3),('Pick 4',e4)) if e]} "
                f"newest={(pick3 or pick4)[0].result_date if (pick3 or pick4) else None}"
            )
            return 1 if (c3 or c4 or e3 or e4) else 0

        # Bounded retries cover missing games, publication waits, and transient DB failures.
        attempts = max(1, args.retries)
        last_code = 1
        for attempt in range(1, attempts + 1):
            log(f"attempt {attempt}/{attempts}")
            last_code = run_once(args)
            if last_code != 2:
                return last_code
            if attempt < attempts:
                time.sleep(max(1, args.retry_sleep_seconds))
        log("exhausted bounded retries")
        return 1
    finally:
        try:
            import fcntl

            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        except Exception:
            pass
        lock.close()


if __name__ == "__main__":
    sys.exit(main())
