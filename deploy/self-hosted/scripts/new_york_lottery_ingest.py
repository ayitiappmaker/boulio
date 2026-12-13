#!/usr/bin/env python3
"""Official New York lottery ingest through the private Contabo gateway."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from new_york_lottery_parse import (LIVE_SOURCE, LIVE_URL, NY_TZ, SOURCE, SOURCE_URL, Result,
                                    expected_slots, parse_live_draws, parse_rows)

LOCK = "/run/boulio-new-york-lottery-ingest.lock"


def log(message: str) -> None:
    print(f"[new-york-lottery-ingest] {datetime.now(NY_TZ).isoformat(timespec='seconds')} {message}", flush=True)


def config() -> tuple[str, str]:
    root = Path(os.environ.get("BOULIO_DEPLOY_ROOT", ""))
    env = root / ".env"
    if root.is_dir() and env.is_file():
        for line in env.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip().strip("\"'"))
    port = os.environ.get("GATEWAY_PORT", "")
    key = os.environ.get("SERVICE_ROLE_KEY", "")
    if not port.isdecimal() or not 1 <= int(port) <= 65535 or not key:
        raise ValueError("private gateway port and service-role key required")
    # Decode the untrusted JWT only to reject obviously wrong credentials.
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


def request_json(url: str, *, headers_: dict[str, str], method: str = "GET", data: object = None,
                 prefer: str = "") -> object:
    body = None if data is None else json.dumps(data).encode()
    request = urllib.request.Request(url, data=body, method=method,
                                     headers={**headers_, **({"Prefer": prefer} if prefer else {})})
    with urllib.request.urlopen(request, timeout=30) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


def fetch_source(start: str, end: str) -> object:
    query = urllib.parse.urlencode({"$where": f"draw_date >= '{start}T00:00:00' AND draw_date <= '{end}T00:00:00'",
                                    "$order": "draw_date DESC", "$limit": "100"})
    return request_json(f"{SOURCE_URL}?{query}", headers_={"User-Agent": "BoulioLotteryIngest/0.1", "Accept": "application/json"})


def fetch_live_source() -> object:
    return request_json(LIVE_URL, headers_={"User-Agent": "BoulioLotteryIngest/0.1",
                                           "Accept": "application/json"})


def existing_row(base: str, key: str, row: Result) -> dict | None:
    params = urllib.parse.urlencode({"state": "eq.New York", "game": f"eq.{row.game}",
                                    "draw": f"eq.{row.draw}", "result_date": f"eq.{row.result_date}",
                                    "select": "id,numbers,source", "limit": 1})
    rows = request_json(f"{base}/rest/v1/lottery_results?{params}", headers_=headers(key))
    if not isinstance(rows, list):
        raise ValueError("invalid database response")
    return rows[0] if rows else None


def persist(base: str, key: str, row: Result) -> str:
    old = existing_row(base, key, row)
    if old is None:
        request_json(f"{base}/rest/v1/lottery_results", headers_=headers(key), method="POST",
                     data=row.as_row(), prefer="return=minimal")
        return "inserted"
    source = str(old.get("source") or "")
    if source in (SOURCE, LIVE_SOURCE) and old.get("numbers") == list(row.numbers):
        return "unchanged"
    if not re.search(r"\b(mock|sample|demo|fixture|test)\b", source, re.I):
        return "conflict"
    params = urllib.parse.urlencode({"id": f"eq.{old['id']}", "source": f"eq.{source}"})
    updated = request_json(f"{base}/rest/v1/lottery_results?{params}", headers_=headers(key),
                           method="PATCH", prefer="return=representation",
                           data={"numbers": list(row.numbers), "source": row.source,
                                 "created_at": datetime.now(timezone.utc).isoformat()})
    if isinstance(updated, list) and len(updated) == 1 and updated[0].get("source") == row.source:
        return "replaced_sample"
    # A concurrent writer won. Never overwrite its result.
    refreshed = existing_row(base, key, row)
    if refreshed and refreshed.get("source") == row.source and refreshed.get("numbers") == list(row.numbers):
        return "unchanged"
    return "conflict"


def run(now: datetime, *, backfill_days: int, recovery_days: int, dry_run: bool) -> tuple[int, dict]:
    slots = expected_slots(now, backfill_days=backfill_days, recovery_days=recovery_days)
    if not slots:
        return 0, {"expected_slots": 0, "verified_slots": 0, "missing_slots": [], "conflicting_slots": [], "failed_writes": []}
    available: dict = {}
    conflicts: set = set()
    malformed: set = set()
    source_errors = []
    try:
        payload = fetch_source(min(s[0] for s in slots).isoformat(), max(s[0] for s in slots).isoformat())
        available, conflicts, malformed = parse_rows(payload)
    except (OSError, ValueError) as exc:
        source_errors.append("historical")
        log(f"historical_source_failure={type(exc).__name__}")
    try:
        live, live_conflicts, live_malformed = parse_live_draws(fetch_live_source())
        conflicts |= live_conflicts
        malformed |= live_malformed
        for slot, row in live.items():
            previous = available.get(slot)
            if previous and previous.numbers != row.numbers:
                conflicts.add(slot)
                available.pop(slot, None)
            elif slot not in conflicts and slot not in malformed:
                # Prefer digit arrays from the Lottery itself for recent slots.
                available[slot] = row
    except (OSError, ValueError) as exc:
        source_errors.append("current")
        log(f"current_source_failure={type(exc).__name__}")
    for slot in conflicts | malformed:
        available.pop(slot, None)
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
            if outcome == "conflict":
                db_conflicts.append(slot)
            else:
                verified.append(slot)
        except (OSError, ValueError, KeyError) as exc:
            failed.append(slot)
            log(f"failed_write slot={slot} error={type(exc).__name__}")
    conflict_slots = sorted((conflicts | malformed | set(db_conflicts)) & set(slots))
    missing = sorted(set(slots) - set(verified) - set(conflict_slots) - set(failed))
    report = {"expected_slots": len(slots), "verified_slots": len(verified),
              "missing_slots": [str(s) for s in missing],
              "conflicting_slots": [str(s) for s in conflict_slots],
              "failed_writes": [str(s) for s in failed], "source_errors": source_errors,
              "dry_run": dry_run}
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
    lock_path = Path(args.lock_file)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("another New York ingest is running")
            return 1
        for attempt in range(args.retries):
            try:
                code, report = run(datetime.now(NY_TZ), backfill_days=args.backfill_days,
                                   recovery_days=args.recovery_days, dry_run=args.dry_run)
                log(json.dumps(report))
                if code == 0 or report["conflicting_slots"]:
                    return code
            except (OSError, ValueError) as exc:
                log(f"source_or_config_failure={type(exc).__name__}: {exc}")
            if attempt + 1 < args.retries:
                time.sleep(args.retry_sleep_seconds)
    return 1


if __name__ == "__main__":
    sys.exit(main())
