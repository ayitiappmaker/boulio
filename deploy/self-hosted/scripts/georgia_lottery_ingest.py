#!/usr/bin/env python3
"""Official Georgia Cash 3 / Cash 4 ingestion through Contabo's loopback gateway."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from georgia_lottery_parse import (GEORGIA_TZ, SOURCE, SOURCE_URL, Result,
                                   expected_slots, parse_draws)

GAME_PAGE = "https://www.galottery.com/en-us/games/draw-games/cash-three.html"
LOCK = "/run/boulio-georgia-lottery-ingest.lock"
USER_AGENT = "BoulioLotteryIngest/0.1 (+https://boulio.app; official-georgia-results)"


def log(message: str) -> None:
    print(f"[georgia-lottery-ingest] {datetime.now(GEORGIA_TZ).isoformat(timespec='seconds')} {message}", flush=True)


def fetch_official() -> object:
    """Use only the public key distributed to visitors by the official game page."""
    with urllib.request.urlopen(urllib.request.Request(
        GAME_PAGE, headers={"User-Agent": USER_AGENT, "Accept": "text/html"}), timeout=20
    ) as response:
        page = response.read(1_000_001).decode("utf-8")
    match = re.search(r"interactive\.variables\.ESA_API_KEY\s*=\s*'([^']+)'", page)
    if not match:
        raise ValueError("official game page does not publish its results API key")
    params = urllib.parse.urlencode({"previous-draws": 35, "game-names": "CASH 3,CASH 4"})
    request = urllib.request.Request(
        f"{SOURCE_URL}?{params}",
        headers={"User-Agent": USER_AGENT, "Accept": "application/json", "X-Esa-Api-Key": match.group(1)},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)


def config() -> tuple[str, str]:
    root = Path(os.environ.get("BOULIO_DEPLOY_ROOT", ""))
    env = root / ".env"
    if root.is_dir() and env.is_file():
        for line in env.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                name, value = line.split("=", 1)
                os.environ.setdefault(name.strip(), value.strip().strip("\"'"))
    port = os.environ.get("GATEWAY_PORT", "")
    key = os.environ.get("SERVICE_ROLE_KEY", "")
    if not port.isdecimal() or not 1 <= int(port) <= 65535 or not key:
        raise ValueError("private gateway port and service-role key required")
    import base64
    try:
        part = key.split(".")[1]
        role = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))).get("role")
    except (IndexError, ValueError):
        role = None
    if role != "service_role":
        raise ValueError("SERVICE_ROLE_KEY must have service_role role")
    return f"http://127.0.0.1:{port}", key


def headers(key: str) -> dict[str, str]:
    return {"apikey": key, "Authorization": f"Bearer {key}",
            "Content-Type": "application/json", "Accept": "application/json"}


def request_json(url: str, *, key: str, method: str = "GET", data: object = None,
                 prefer: str = "") -> object:
    body = None if data is None else json.dumps(data).encode()
    request = urllib.request.Request(url, data=body, method=method,
                                     headers={**headers(key), **({"Prefer": prefer} if prefer else {})})
    with urllib.request.urlopen(request, timeout=30) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


def existing_row(base: str, key: str, row: Result) -> dict | None:
    params = urllib.parse.urlencode({"state": "eq.Georgia", "game": f"eq.{row.game}",
                                    "draw": f"eq.{row.draw}", "result_date": f"eq.{row.result_date}",
                                    "select": "id,numbers,source", "limit": 1})
    rows = request_json(f"{base}/rest/v1/lottery_results?{params}", key=key)
    if not isinstance(rows, list):
        raise ValueError("invalid database response")
    return rows[0] if rows else None


def persist(base: str, key: str, row: Result) -> str:
    old = existing_row(base, key, row)
    if old is None:
        request_json(f"{base}/rest/v1/lottery_results", key=key, method="POST",
                     data=row.as_row(), prefer="return=minimal")
        return "inserted"
    observed_source = str(old.get("source") or "")
    if observed_source == SOURCE and old.get("numbers") == list(row.numbers):
        return "unchanged"
    if not re.search(r"\b(mock|sample|demo|fixture|test)\b", observed_source, re.I):
        return "conflict"
    params = urllib.parse.urlencode({"id": f"eq.{old['id']}", "source": f"eq.{observed_source}"})
    updated = request_json(f"{base}/rest/v1/lottery_results?{params}", key=key,
                           method="PATCH", prefer="return=representation",
                           data={"numbers": list(row.numbers), "source": row.source,
                                 "created_at": datetime.now(timezone.utc).isoformat()})
    if isinstance(updated, list) and len(updated) == 1 and updated[0].get("source") == SOURCE:
        return "replaced_sample"
    refreshed = existing_row(base, key, row)
    if refreshed and refreshed.get("source") == SOURCE and refreshed.get("numbers") == list(row.numbers):
        return "unchanged"
    return "conflict"


def run(now: datetime, *, backfill_days: int, recovery_days: int, dry_run: bool) -> tuple[int, dict]:
    slots = expected_slots(now, backfill_days=backfill_days, recovery_days=recovery_days)
    if not slots:
        return 0, {"expected_slots": 0, "verified_slots": 0, "missing_slots": [],
                   "conflicting_slots": [], "failed_writes": [], "source_errors": []}
    source_errors: list[str] = []
    try:
        available, conflicts, malformed = parse_draws(fetch_official())
    except (OSError, ValueError) as exc:
        available, conflicts, malformed = {}, set(), set()
        source_errors.append(type(exc).__name__)
        log(f"source_failure={type(exc).__name__}")
    base, key = (None, None) if dry_run else config()
    verified, failed, db_conflicts = [], [], []
    for slot in slots:
        row = available.get(slot)
        if row is None or slot in conflicts or slot in malformed:
            continue
        if dry_run:
            verified.append(slot)
            continue
        try:
            outcome = persist(base, key, row)
            (db_conflicts if outcome == "conflict" else verified).append(slot)
        except (OSError, ValueError, KeyError) as exc:
            failed.append(slot)
            log(f"failed_write slot={slot} error={type(exc).__name__}")
    bad = sorted((conflicts | malformed | set(db_conflicts)) & set(slots))
    missing = sorted(set(slots) - set(verified) - set(bad) - set(failed))
    report = {"expected_slots": len(slots), "verified_slots": len(verified),
              "missing_slots": [str(slot) for slot in missing],
              "conflicting_slots": [str(slot) for slot in bad],
              "failed_writes": [str(slot) for slot in failed],
              "source_errors": source_errors, "dry_run": dry_run}
    return (0 if len(verified) == len(slots) else 1), report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backfill-days", type=int, default=0)
    parser.add_argument("--recovery-days", type=int, default=3)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--retry-sleep-seconds", type=int, default=30)
    parser.add_argument("--lock-file", default=LOCK)
    args = parser.parse_args()
    if not 0 <= args.backfill_days <= 30 or not 0 <= args.recovery_days <= 7 or not 1 <= args.retries <= 6:
        parser.error("out-of-bounds day or retry count")
    import fcntl
    path = Path(args.lock_file)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("another Georgia ingest is running")
            return 1
        for attempt in range(args.retries):
            code, report = run(datetime.now(GEORGIA_TZ), backfill_days=args.backfill_days,
                               recovery_days=args.recovery_days, dry_run=args.dry_run)
            log(json.dumps(report))
            if code == 0 or report["conflicting_slots"]:
                return code
            if attempt + 1 < args.retries:
                time.sleep(args.retry_sleep_seconds)
    return 1


if __name__ == "__main__":
    sys.exit(main())
