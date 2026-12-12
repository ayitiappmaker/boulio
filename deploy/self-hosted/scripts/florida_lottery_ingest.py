#!/usr/bin/env python3
"""Official Florida Lottery Pick 3 / Pick 4 ingest for Contabo.

Fetches official history PDFs from files.floridalottery.com, normalizes Midday
and Evening results into public.lottery_results, and upserts idempotently with
the existing unique (state, game, draw, result_date) key.

Writes require the service-role key on the server. Public clients stay read-only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime
from pathlib import Path

from florida_lottery_parse import (
    FLORIDA_TZ,
    FloridaDrawResult,
    OFFICIAL_PICK3_URL,
    OFFICIAL_PICK4_URL,
    decide_upsert_action,
    expected_session_for_now,
    filter_completed_days,
    parse_history_text,
)

USER_AGENT = "BoulioLotteryIngest/0.1 (+https://boulio.app; official-florida-results)"
DEFAULT_LOCK = "/run/boulio-florida-lottery-ingest.lock"
MAX_RETRIES = 6
RETRY_SLEEP_SECONDS = 30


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


def resolve_config() -> tuple[str, str]:
    deploy_root = Path(os.environ.get("BOULIO_DEPLOY_ROOT", "")).expanduser()
    if deploy_root.is_dir():
        load_env_file(deploy_root / ".env")
    base = (os.environ.get("SUPABASE_PUBLIC_URL") or os.environ.get("SUPABASE_URL") or "").rstrip("/")
    key = (os.environ.get("SERVICE_ROLE_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
    if not base or not key:
        raise SystemExit("SERVICE_ROLE_KEY and SUPABASE_PUBLIC_URL (or SUPABASE_URL) are required server-side.")
    if "service_role" not in _jwt_role_hint(key) and os.environ.get("BOULIO_ALLOW_NON_SERVICE_ROLE") != "1":
        # Soft check only: do not print the key.
        log("warning: SERVICE_ROLE_KEY does not look like a service_role JWT; continuing")
    return base, key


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


def pdf_to_text(data: bytes) -> str:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise SystemExit("pypdf is required on the ingest host (pip install pypdf)") from exc
    with tempfile.NamedTemporaryFile(suffix=".pdf") as handle:
        handle.write(data)
        handle.flush()
        reader = PdfReader(handle.name)
        return "\n".join((page.extract_text() or "") for page in reader.pages)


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
        f"&select=id,state,game,draw,result_date,numbers,source&limit=1"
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


def replace_row(base_url: str, service_role_key: str, existing_id: str, row: FloridaDrawResult) -> None:
    payload = {
        "numbers": list(row.numbers),
        "source": row.source,
    }
    request = urllib.request.Request(
        f"{base_url}/rest/v1/lottery_results?id=eq.{urllib.parse.quote(existing_id)}",
        data=json.dumps(payload).encode("utf-8"),
        headers={**service_headers(service_role_key), "Prefer": "return=minimal"},
        method="PATCH",
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        response.read()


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
                replace_row(base_url, service_role_key, str(existing["id"]), row)
                stats["replaced_sample"] += 1
                log(
                    f"replaced_sample Florida {row.game} {row.draw} {row.result_date.isoformat()} "
                    f"numbers={''.join(row.numbers)}"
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


def load_official_game(game: str) -> list[FloridaDrawResult]:
    url = OFFICIAL_PICK3_URL if game == "Pick 3" else OFFICIAL_PICK4_URL
    log(f"fetching {game} from official PDF")
    text = pdf_to_text(fetch_pdf_bytes(url))
    return parse_history_text(game, text)


def select_live_rows(
    pick3: list[FloridaDrawResult],
    pick4: list[FloridaDrawResult],
    *,
    session: str | None,
    now: datetime,
) -> list[FloridaDrawResult]:
    target_session = session or expected_session_for_now(now)
    if target_session is None:
        log("outside Florida Midday/Evening publish windows; nothing to live-ingest")
        return []
    today = now.astimezone(FLORIDA_TZ).date()
    selected: list[FloridaDrawResult] = []
    for row in pick3 + pick4:
        if row.result_date == today and row.draw == target_session:
            selected.append(row)
    if not selected:
        log(f"awaiting official publication for Florida {today.isoformat()} {target_session}")
    return selected


def select_backfill_rows(
    pick3: list[FloridaDrawResult],
    pick4: list[FloridaDrawResult],
    *,
    days: int,
    now: datetime,
) -> list[FloridaDrawResult]:
    # A completed day needs all four Florida slots.
    p3 = filter_completed_days(pick3, completed_days=days * 2, now=now)  # temporary wide pool
    p4 = filter_completed_days(pick4, completed_days=days * 2, now=now)
    p3_dates = {row.result_date for row in p3 if row.draw == "Midday"} & {
        row.result_date for row in p3 if row.draw == "Evening"
    }
    p4_dates = {row.result_date for row in p4 if row.draw == "Midday"} & {
        row.result_date for row in p4 if row.draw == "Evening"
    }
    complete = sorted(p3_dates & p4_dates, reverse=True)[:days]
    wanted = set(complete)
    rows = [row for row in p3 + p4 if row.result_date in wanted]
    log(
        f"backfill selected {len(complete)} completed days "
        f"({len(rows)} slots); dates={[d.isoformat() for d in complete]}"
    )
    return rows


def run_once(args: argparse.Namespace) -> int:
    base_url, service_key = resolve_config()
    now = datetime.now(FLORIDA_TZ)
    pick3 = load_official_game("Pick 3")
    pick4 = load_official_game("Pick 4")
    if args.backfill_days:
        rows = select_backfill_rows(pick3, pick4, days=args.backfill_days, now=now)
    else:
        rows = select_live_rows(pick3, pick4, session=args.session, now=now)
        if not rows and args.wait_for_publication:
            return 2  # signal retry
    stats = persist_results(base_url, service_key, rows)
    log(
        "run_complete "
        + " ".join(f"{key}={value}" for key, value in stats.items())
        + f" conflicts={stats['conflicts']}"
    )
    if stats["conflicts"] or stats["failed"]:
        return 1
    if args.backfill_days and stats["retrieved"] < args.backfill_days * 4:
        log(
            f"backfill incomplete: retrieved {stats['retrieved']} slots, "
            f"expected {args.backfill_days * 4}"
        )
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backfill-days", type=int, default=0, help="Upsert N fully completed Florida days")
    parser.add_argument("--session", choices=["Midday", "Evening"], default=None)
    parser.add_argument("--wait-for-publication", action="store_true")
    parser.add_argument("--retries", type=int, default=MAX_RETRIES)
    parser.add_argument("--retry-sleep-seconds", type=int, default=RETRY_SLEEP_SECONDS)
    parser.add_argument("--lock-file", default=os.environ.get("BOULIO_LOTTERY_INGEST_LOCK", DEFAULT_LOCK))
    parser.add_argument("--dry-parse-only", action="store_true", help="Fetch/parse only; no database writes")
    args = parser.parse_args(argv)

    lock = acquire_lock(args.lock_file)
    try:
        if args.dry_parse_only:
            pick3 = load_official_game("Pick 3")
            pick4 = load_official_game("Pick 4")
            log(f"parsed pick3={len(pick3)} pick4={len(pick4)} newest={pick3[0].result_date if pick3 else None}")
            return 0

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
