"""Pure normalization of Georgia Lottery Cash 3 / Cash 4 draw responses."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

GEORGIA_TZ = ZoneInfo("America/New_York")
SOURCE_URL = "https://gas-v2.p1.awc.lotteryservices.net/api/v2/draw-games/draws/"
SOURCE = f"Georgia Lottery official Cash 3/Cash 4 results ({SOURCE_URL})"
GAME_MAP = {"CASH 3": ("Pick 3", 3), "CASH 4": ("Pick 4", 4)}
SESSIONS = {"MIDDAY": "Midday", "EVENING": "Evening", "NIGHT": "Night"}
# Published official draw times, not wager-close timestamps in the API.
DRAW_TIMES = {"Midday": (12, 29), "Evening": (18, 59), "Night": (23, 34)}
Slot = tuple[date, str, str]


@dataclass(frozen=True)
class Result:
    result_date: date
    draw: str
    game: str
    numbers: tuple[str, ...]
    source: str = SOURCE

    def slot(self) -> Slot:
        return self.result_date, self.draw, self.game

    def as_row(self) -> dict[str, object]:
        return {"state": "Georgia", "game": self.game, "draw": self.draw,
                "result_date": self.result_date.isoformat(), "numbers": list(self.numbers),
                "source": self.source}


def parse_draws(payload: object) -> tuple[dict[Slot, Result], set[Slot], set[Slot]]:
    """Return valid, conflicting, and malformed identities independently."""
    if not isinstance(payload, dict) or not isinstance(payload.get("draws"), list):
        raise ValueError("official response must contain draws array")
    rows: dict[Slot, Result] = {}
    conflicts: set[Slot] = set()
    malformed: set[Slot] = set()
    for item in payload["draws"]:
        if not isinstance(item, dict):
            raise ValueError("invalid official draw object")
        name = item.get("gameName")
        session_name = item.get("name")
        if name not in GAME_MAP or session_name not in SESSIONS:
            raise ValueError("unexpected game or drawing session")
        raw_time = item.get("drawTime")
        if not isinstance(raw_time, (int, float)) or isinstance(raw_time, bool):
            raise ValueError("drawTime must be a numeric epoch milliseconds value")
        try:
            day = datetime.fromtimestamp(raw_time / 1000, GEORGIA_TZ).date()
        except (OverflowError, OSError, ValueError) as exc:
            raise ValueError("invalid drawTime") from exc
        game, width = GAME_MAP[name]
        slot = (day, SESSIONS[session_name], game)
        if item.get("status") != "PAYABLE":
            continue  # OPEN/CLOSED without final payable results is not verified.
        results = item.get("results")
        if not isinstance(results, list):
            malformed.add(slot)
            rows.pop(slot, None)
            continue
        primary = [entry.get("primary") for entry in results
                   if isinstance(entry, dict) and entry.get("drawType") == "Regular"]
        if len(primary) != 1 or not isinstance(primary[0], list) or len(primary[0]) != width or any(
            not isinstance(digit, str) or not re.fullmatch(r"[0-9]", digit)
            for digit in primary[0]
        ):
            malformed.add(slot)
            rows.pop(slot, None)
            continue
        row = Result(day, SESSIONS[session_name], game, tuple(primary[0]))
        previous = rows.get(slot)
        if previous and previous.numbers != row.numbers:
            conflicts.add(slot)
            rows.pop(slot, None)
        elif slot not in conflicts and slot not in malformed:
            rows[slot] = row
    for slot in conflicts | malformed:
        rows.pop(slot, None)
    return rows, conflicts, malformed


def expected_slots(now: datetime, *, backfill_days: int = 0, recovery_days: int = 3) -> list[Slot]:
    local = now.astimezone(GEORGIA_TZ)
    last_completed = (local.date() if (local.hour, local.minute) >= DRAW_TIMES["Night"]
                      else local.date() - timedelta(days=1))
    days = ([last_completed - timedelta(days=i) for i in range(backfill_days)]
            if backfill_days else
            [local.date() - timedelta(days=i) for i in range(recovery_days, -1, -1)])
    slots: list[Slot] = []
    for day in days:
        for session, draw_time in DRAW_TIMES.items():
            if backfill_days or day < local.date() or (local.hour, local.minute) >= draw_time:
                for game in ("Pick 3", "Pick 4"):
                    slots.append((day, session, game))
    return slots
