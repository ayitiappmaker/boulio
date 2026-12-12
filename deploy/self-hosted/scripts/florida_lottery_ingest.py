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


def replace_sample_row(
    base_url: str,
    service_role_key: str,
    existing: dict[str, object],
    row: FloridaDrawResult,
) -> str:
    """Replace a sample row with official data.

    Re-reads before PATCH so a concurrently verified official row cannot be
    overwritten. Updates created_at so the existing timestamp field reflects
    official ingestion time (no schema migration).
    """
    existing_id = str(existing["id"])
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
    if not is_sample_source(str(refreshed.get("source") or "")):
        return "conflict"
    if str(refreshed.get("id")) != existing_id:
        return "conflict"

    payload = {
        "numbers": list(row.numbers),
        "source": row.source,
        # Reuse created_at as the only available ingestion timestamp field.
        "created_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    request = urllib.request.Request(
        f"{base_url}/rest/v1/lottery_results?id=eq.{urllib.parse.quote(existing_id)}",
        data=json.dumps(payload).encode("utf-8"),
        headers={**service_headers(service_role_key), "Prefer": "return=representation"},
        method="PATCH",
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        body = response.read().decode("utf-8")
    updated = json.loads(body) if body else []
    if not updated:
        # Row disappeared or filter matched nothing — fail closed for this write.
        raise RuntimeError("sample replace matched no row")
    updated_source = str((updated[0] or {}).get("source") or "")
    if is_sample_source(updated_source):
        raise RuntimeError("sample replace did not persist official source")
    return "replaced_sample"


def persist_results(
    base_url: str,
    service_role_key: str,
    rows: list[FloridaDrawResult],
) -> dict[str, int]:
    stats = {
        "retrieved": len(rows),
        "inserted": 0,
        "unchanged": 0,
        "replaced_sample": 0,
        "conflicts": 0,
        "failed": 0,
    }
    for row in rows:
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
                stats["inserted"] += 1
                log(
                    f"inserted Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                    f"numbers={''.join(row.numbers)} fireball={row.fireball}"
                )
            elif action == "unchanged":
                stats["unchanged"] += 1
            elif action == "replace_sample":
                assert existing is not None
                outcome = replace_sample_row(base_url, service_role_key, existing, row)
                if outcome == "replaced_sample":
                    stats["replaced_sample"] += 1
                    log(
                        f"replaced_sample Florida {row.game} {row.draw} "
                        f"{row.result_date.isoformat()} numbers={''.join(row.numbers)}"
                    )
                elif outcome == "inserted":
                    stats["inserted"] += 1
                    log(
                        f"inserted Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                        f"numbers={''.join(row.numbers)} fireball={row.fireball}"
                    )
                else:
                    stats["conflicts"] += 1
                    log(
                        f"conflict Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                        f"(sample replace aborted; row is no longer sample)"
                    )
            else:
                stats["conflicts"] += 1
                log(
                    f"conflict Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                    f"existing={''.join(str(v) for v in (existing or {}).get('numbers') or [])} "
                    f"incoming={''.join(row.numbers)} (left unchanged)"
                )
        except Exception as exc:  # noqa: BLE001 — per-row isolation
            stats["failed"] += 1
            log(f"failed Florida {row.game} {row.draw} {row.result_date.isoformat()}: {exc}")
    return stats


def load_official_game(game: str) -> tuple[list[FloridaDrawResult], list]:
    url = OFFICIAL_PICK3_URL if game == "Pick 3" else OFFICIAL_PICK4_URL
    log(f"fetching {game} from official session-labeled PDF")
    outcome = parse_session_labeled_pdf(game, fetch_pdf_bytes(url))
    if outcome.conflicts:
        for conflict in outcome.conflicts:
            log(
                f"source_conflict {conflict.game} {conflict.draw} "
                f"{conflict.result_date.isoformat()} "
                f"{''.join(conflict.first)}!={''.join(conflict.second)}"
            )
    return outcome.results, outcome.conflicts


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
) -> tuple[list[FloridaDrawResult], dict[str, object]]:
    target_days = previous_completed_calendar_days(days=days, now=now)
    expected = expected_florida_slots(target_days)
    available = index_results(pick3 + pick4)
    selected, missing = select_rows_for_slots(available, expected)
    report = coverage_report(expected=expected, available=selected)
    log(
        "backfill_target "
        f"days={[d.isoformat() for d in target_days]} "
        f"expected={report['expected_slots']} "
        f"verified={report['verified_slots']} "
        f"missing={len(report['missing_slots'])}"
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
    base_url, service_key = resolve_config()
    now = datetime.now(FLORIDA_TZ)

    source_conflicts = 0
    try:
        pick3, conflicts3 = load_official_game("Pick 3")
        pick4, conflicts4 = load_official_game("Pick 4")
        source_conflicts = len(conflicts3) + len(conflicts4)
    except Exception as exc:  # noqa: BLE001
        log(f"source_failure: {exc}")
        if args.wait_for_publication and not args.backfill_days:
            return 2
        return 1

    if args.backfill_days:
        rows, report = select_backfill_rows(
            pick3, pick4, days=args.backfill_days, now=now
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

    try:
        stats = persist_results(base_url, service_key, rows)
    except Exception as exc:  # noqa: BLE001
        log(f"database_failure: {exc}")
        if args.wait_for_publication and not args.backfill_days:
            return 2
        return 1

    if args.backfill_days:
        final_report = coverage_report(
            expected=expected_florida_slots(
                previous_completed_calendar_days(days=args.backfill_days, now=now)
            ),
            available=rows,
            persist_stats=stats,
        )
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
        + " ".join(f"{key}={value}" for key, value in stats.items())
        + f" source_conflicts={source_conflicts}"
    )

    if source_conflicts or stats["conflicts"] or stats["failed"]:
        return 1
    if args.backfill_days:
        if not report.get("complete"):
            return 1
        return 0

    # Live/recovery: retry while publish-window targets remain missing.
    missing = report.get("missing") or []
    publish_session = report.get("publish_window_session")
    if args.wait_for_publication and publish_session:
        today = now.astimezone(FLORIDA_TZ).date()
        waiting = [
            item
            for item in missing
            if item["result_date"] == today.isoformat() and item["draw"] == publish_session
        ]
        if waiting:
            return 2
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
            pick3, c3 = load_official_game("Pick 3")
            pick4, c4 = load_official_game("Pick 4")
            log(
                f"parsed pick3={len(pick3)} pick4={len(pick4)} "
                f"source_conflicts={len(c3)+len(c4)} "
                f"newest={pick3[0].result_date if pick3 else None}"
            )
            return 1 if (c3 or c4) else 0

        attempts = max(1, args.retries if args.wait_for_publication and not args.backfill_days else 1)
        last_code = 1
        for attempt in range(1, attempts + 1):
            log(f"attempt {attempt}/{attempts}")
            last_code = run_once(args)
            if last_code != 2:
                return last_code
            if attempt < attempts:
                time.sleep(max(1, args.retry_sleep_seconds))
        log("exhausted publication wait retries")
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
