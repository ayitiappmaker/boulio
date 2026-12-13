"""Normalize the official NY State Numbers / Win 4 daily dataset."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

NY_TZ = ZoneInfo("America/New_York")
SOURCE_URL = "https://data.ny.gov/resource/hsys-3def.json"
SOURCE = f"New York State Open Data official lottery results ({SOURCE_URL})"
LIVE_URL = "https://nylottery.ny.gov/nyl-api/games/all/draws"
LIVE_SOURCE = f"New York Lottery official current results ({LIVE_URL})"
FIELDS = {
    ("Midday", "Pick 3"): ("midday_daily", 3),
    ("Evening", "Pick 3"): ("evening_daily", 3),
    ("Midday", "Pick 4"): ("midday_win_4", 4),
    ("Evening", "Pick 4"): ("evening_win_4", 4),
}
DRAW_TIMES = {"Midday": (14, 30), "Evening": (22, 30)}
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
        return {"state": "New York", "game": self.game, "draw": self.draw,
                "result_date": self.result_date.isoformat(), "numbers": list(self.numbers),
                "source": self.source}


def parse_rows(payload: object) -> tuple[dict[Slot, Result], set[Slot], set[Slot]]:
    """Return valid, conflicting, and malformed identities; exclude entire bad identities."""
    if not isinstance(payload, list):
        raise ValueError("official response must be a JSON array")
    results: dict[Slot, Result] = {}
    conflicts: set[Slot] = set()
    malformed: set[Slot] = set()
    for item in payload:
        if not isinstance(item, dict) or not isinstance(item.get("draw_date"), str):
            raise ValueError("official response contains a row without draw_date")
        raw_date = item["draw_date"]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T00:00:00(?:\.\d{3})?", raw_date):
            raise ValueError(f"invalid official draw date: {raw_date!r}")
        day = date.fromisoformat(raw_date[:10])
        for (session, game), (field, width) in FIELDS.items():
            slot = (day, session, game)
            value = item.get(field)
            if value is None or value == "":
                continue
            # Socrata stores digit strings without leading zeros. Fixed-width
            # zero padding reconstructs the lottery's canonical digit sequence.
            if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,%d}" % width, value):
                malformed.add(slot)
                results.pop(slot, None)
                continue
            digits = tuple(value.zfill(width))
            previous = results.get(slot)
            if previous and previous.numbers != digits:
                conflicts.add(slot)
                results.pop(slot, None)
            elif slot not in conflicts and slot not in malformed:
                results[slot] = Result(day, session, game, digits)
    for slot in conflicts | malformed:
        results.pop(slot, None)
    return results, conflicts, malformed


def expected_slots(now: datetime, *, backfill_days: int = 0, recovery_days: int = 3) -> list[Slot]:
    local = now.astimezone(NY_TZ)
    last_completed = (local.date() if (local.hour, local.minute) >= DRAW_TIMES["Evening"]
                      else local.date() - timedelta(days=1))
    days = ([last_completed - timedelta(days=i) for i in range(backfill_days)]
            if backfill_days else
            [local.date() - timedelta(days=i) for i in range(recovery_days, -1, -1)])
    slots = []
    for day in days:
        for session, (hour, minute) in DRAW_TIMES.items():
            if backfill_days or day < local.date() or (local.hour, local.minute) >= (hour, minute):
                for game in ("Pick 3", "Pick 4"):
                    slots.append((day, session, game))
    return slots


def parse_live_draws(payload: object) -> tuple[dict[Slot, Result], set[Slot], set[Slot]]:
    """Parse the public endpoint requested by the Lottery's draw-game pages."""
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
        raise ValueError("invalid Lottery current-results response")
    results: dict[Slot, Result] = {}
    conflicts: set[Slot] = set()
    malformed: set[Slot] = set()
    for source_game, game, width in (("numbers", "Pick 3", 3), ("win4", "Pick 4", 4)):
        group = payload["data"].get(source_game)
        if not isinstance(group, dict) or not isinstance(group.get("draws"), list):
            raise ValueError(f"missing {source_game} draws")
        for draw in group["draws"]:
            if not isinstance(draw, dict) or draw.get("gameName") != source_game:
                raise ValueError(f"invalid {source_game} draw identity")
            period = draw.get("drawPeriod")
            if period not in (1, 2) or isinstance(period, bool):
                raise ValueError(f"invalid {source_game} session")
            session = "Midday" if period == 1 else "Evening"
            timestamp = draw.get("drawTime")
            if not isinstance(timestamp, (int, float)) or isinstance(timestamp, bool):
                raise ValueError(f"invalid {source_game} draw time")
            day = datetime.fromtimestamp(timestamp / 1000, NY_TZ).date()
            slot = (day, session, game)
            # Upcoming draws have no certified result; never infer one.
            if draw.get("status") != 22 or not draw.get("results"):
                continue
            matches = [item for item in draw["results"] if isinstance(item, dict)
                       and item.get("prizeTierId") == "Regular"]
            if len(matches) != 1 or not isinstance(matches[0].get("primary"), list):
                malformed.add(slot)
                results.pop(slot, None)
                continue
            digits = matches[0]["primary"]
            if len(digits) != width or any(not isinstance(d, str) or not re.fullmatch(r"[0-9]", d)
                                           for d in digits):
                malformed.add(slot)
                results.pop(slot, None)
                continue
            row = Result(day, session, game, tuple(digits), LIVE_SOURCE)
            if slot in results and results[slot].numbers != row.numbers:
                conflicts.add(slot)
                results.pop(slot, None)
            elif slot not in conflicts and slot not in malformed:
                results[slot] = row
    for slot in conflicts | malformed:
        results.pop(slot, None)
    return results, conflicts, malformed
