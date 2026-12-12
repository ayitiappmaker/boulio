#!/usr/bin/env python3
"""Pure parsing/normalization for official Florida Lottery Pick 3 / Pick 4 history text.

The official machine-readable history PDFs extract to lines like:
  12/11/2026 0 - 9 - 7   FB 0 9 - 2 - 4   FB 3

Main winning digits stay separate from FIREBALL. This module never invents results.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

FLORIDA_TZ = ZoneInfo("America/New_York")
OFFICIAL_SOURCE_PICK3 = (
    "Florida Lottery official winning numbers history "
    "(https://files.floridalottery.com/exptkt/pick3_winning-numbers-history.pdf)"
)
OFFICIAL_SOURCE_PICK4 = (
    "Florida Lottery official winning numbers history "
    "(https://files.floridalottery.com/exptkt/pick4_winning-numbers-history.pdf)"
)
OFFICIAL_PICK3_URL = "https://files.floridalottery.com/exptkt/pick3_winning-numbers-history.pdf"
OFFICIAL_PICK4_URL = "https://files.floridalottery.com/exptkt/pick4_winning-numbers-history.pdf"

# Confirmed on floridalottery.com Pick 3 / Pick 4 game pages.
FLORIDA_MIDDAY_LOCAL = (13, 30)
FLORIDA_EVENING_LOCAL = (21, 45)

SAMPLE_SOURCE_RE = re.compile(r"\b(mock|sample|demo|fixture|test)\b", re.I)

DRAW_LINE_RE = re.compile(
    r"""
    ^\s*
    (?P<month>\d{1,2})/(?P<day>\d{1,2})/(?P<year>\d{4}|\d{2})
    \s+
    (?P<body>.+?)
    \s*$
    """,
    re.VERBOSE,
)

SESSION_BODY_RE = {
    3: re.compile(
        r"""
        ^\s*
        (?P<m0>\d)\s*-\s*(?P<m1>\d)\s*-\s*(?P<m2>\d)
        (?:\s+FB\s+(?P<mfb>\d))?
        \s+
        (?P<e0>\d)\s*-\s*(?P<e1>\d)\s*-\s*(?P<e2>\d)
        (?:\s+FB\s+(?P<efb>\d))?
        \s*$
        """,
        re.VERBOSE,
    ),
    4: re.compile(
        r"""
        ^\s*
        (?P<m0>\d)\s*-\s*(?P<m1>\d)\s*-\s*(?P<m2>\d)\s*-\s*(?P<m3>\d)
        (?:\s+FB\s+(?P<mfb>\d))?
        \s+
        (?P<e0>\d)\s*-\s*(?P<e1>\d)\s*-\s*(?P<e2>\d)\s*-\s*(?P<e3>\d)
        (?:\s+FB\s+(?P<efb>\d))?
        \s*$
        """,
        re.VERBOSE,
    ),
}


@dataclass(frozen=True)
class FloridaDrawResult:
    state: str
    game: str
    draw: str  # Midday | Evening (Florida). Morning/Night reserved for other states.
    result_date: date
    numbers: tuple[str, ...]
    fireball: str | None
    source: str

    def as_row(self) -> dict[str, object]:
        return {
            "state": self.state,
            "game": self.game,
            "draw": self.draw,
            "result_date": self.result_date.isoformat(),
            "numbers": list(self.numbers),
            "source": self.source,
        }


def official_source_for_game(game: str) -> str:
    if game == "Pick 3":
        return OFFICIAL_SOURCE_PICK3
    if game == "Pick 4":
        return OFFICIAL_SOURCE_PICK4
    raise ValueError(f"unsupported Florida game: {game}")


def digit_count_for_game(game: str) -> int:
    if game == "Pick 3":
        return 3
    if game == "Pick 4":
        return 4
    raise ValueError(f"unsupported Florida game: {game}")


def is_sample_source(source: str | None) -> bool:
    return bool(source and SAMPLE_SOURCE_RE.search(source))


def parse_official_draw_date(raw: str) -> date:
    month_s, day_s, year_s = raw.strip().split("/")
    month = int(month_s)
    day = int(day_s)
    year = int(year_s)
    if year < 100:
        year += 2000
    parsed = date(year, month, day)
    # Reject absurd future dates far beyond a sane ingest horizon.
    today = datetime.now(FLORIDA_TZ).date()
    if parsed > today:
        raise ValueError(f"draw date is in the future: {parsed.isoformat()}")
    if parsed.year < 1988:
        raise ValueError(f"draw date is before Florida Pick history: {parsed.isoformat()}")
    return parsed


def validate_numbers(game: str, numbers: list[str] | tuple[str, ...]) -> tuple[str, ...]:
    expected = digit_count_for_game(game)
    if len(numbers) != expected:
        raise ValueError(f"{game} requires exactly {expected} digits, got {len(numbers)}")
    normalized: list[str] = []
    for value in numbers:
        text = str(value).strip()
        if not re.fullmatch(r"\d", text):
            raise ValueError(f"invalid digit {value!r}; leading zeros must be single-digit strings")
        normalized.append(text)
    return tuple(normalized)


def validate_fireball(fireball: str | None) -> str | None:
    if fireball is None or fireball == "":
        return None
    text = str(fireball).strip()
    if not re.fullmatch(r"\d", text):
        raise ValueError(f"invalid fireball {fireball!r}")
    return text


def validate_session(draw: str) -> str:
    # Florida currently uses Midday/Evening only. Keep Morning/Night recognized as
    # valid future session names so parsers for other states are not forced into a
    # two-session-only model at the type level of this module.
    allowed = {"Morning", "Midday", "Evening", "Night"}
    if draw not in allowed:
        raise ValueError(f"unsupported drawing session: {draw}")
    if draw not in {"Midday", "Evening"}:
        raise ValueError(f"Florida ingest does not publish {draw} sessions")
    return draw


def parse_history_text(game: str, text: str) -> list[FloridaDrawResult]:
    if game not in {"Pick 3", "Pick 4"}:
        raise ValueError(f"unsupported Florida game: {game}")
    if not text or not text.strip():
        raise ValueError("empty official source response")

    digit_count = digit_count_for_game(game)
    body_re = SESSION_BODY_RE[digit_count]
    source = official_source_for_game(game)
    results: list[FloridaDrawResult] = []
    seen: set[tuple[str, str, str]] = set()

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("Draw Date") or "Last Queried" in line:
            continue
        match = DRAW_LINE_RE.match(line)
        if not match:
            continue
        try:
            result_date = parse_official_draw_date(
                f"{match.group('month')}/{match.group('day')}/{match.group('year')}"
            )
        except ValueError:
            # Skip incomplete trailing page fragments rather than failing the whole file.
            continue
        body = match.group("body")
        body_match = body_re.match(body)
        if not body_match:
            # Malformed or truncated row; skip.
            continue

        midday_nums = [body_match.group(f"m{i}") for i in range(digit_count)]
        evening_nums = [body_match.group(f"e{i}") for i in range(digit_count)]
        midday_fb = validate_fireball(body_match.group("mfb"))
        evening_fb = validate_fireball(body_match.group("efb"))

        for draw, nums, fb in (
            ("Midday", midday_nums, midday_fb),
            ("Evening", evening_nums, evening_fb),
        ):
            numbers = validate_numbers(game, nums)
            key = (result_date.isoformat(), draw, game)
            if key in seen:
                continue
            seen.add(key)
            results.append(
                FloridaDrawResult(
                    state="Florida",
                    game=game,
                    draw=validate_session(draw),
                    result_date=result_date,
                    numbers=numbers,
                    fireball=fb,
                    source=source,
                )
            )

    if not results:
        raise ValueError(f"no parseable {game} draws found in official source text")
    results.sort(key=lambda row: (row.result_date, 0 if row.draw == "Midday" else 1), reverse=True)
    return results


def filter_completed_days(
    results: list[FloridaDrawResult],
    *,
    completed_days: int,
    now: datetime | None = None,
) -> list[FloridaDrawResult]:
    """Return draws for the previous N fully completed Florida drawing days.

    A day is complete only when both Midday and Evening exist for that date in the
    official payload (for each requested game slice passed in).
    """
    if completed_days < 1:
        raise ValueError("completed_days must be >= 1")
    now = now or datetime.now(FLORIDA_TZ)
    today = now.astimezone(FLORIDA_TZ).date()

    by_date: dict[date, dict[str, FloridaDrawResult]] = {}
    for row in results:
        by_date.setdefault(row.result_date, {})[row.draw] = row

    complete_dates = sorted(
        (
            day
            for day, sessions in by_date.items()
            if "Midday" in sessions and "Evening" in sessions and day <= today
        ),
        reverse=True,
    )
    selected = complete_dates[:completed_days]
    selected_set = set(selected)
    return [row for row in results if row.result_date in selected_set]


def expected_session_for_now(now: datetime | None = None) -> str | None:
    """Return Midday/Evening when inside a post-draw publish window, else None."""
    now = (now or datetime.now(FLORIDA_TZ)).astimezone(FLORIDA_TZ)
    minutes = now.hour * 60 + now.minute
    midday = FLORIDA_MIDDAY_LOCAL[0] * 60 + FLORIDA_MIDDAY_LOCAL[1]
    evening = FLORIDA_EVENING_LOCAL[0] * 60 + FLORIDA_EVENING_LOCAL[1]
    # Bounded windows after expected draw times (publication lag + retries).
    if midday <= minutes <= midday + 45:
        return "Midday"
    if evening <= minutes <= evening + 45:
        return "Evening"
    return None


def decide_upsert_action(
    *,
    existing: dict[str, object] | None,
    incoming: FloridaDrawResult,
) -> str:
    """Return insert | unchanged | replace_sample | conflict."""
    if existing is None:
        return "insert"
    existing_numbers = tuple(str(value) for value in (existing.get("numbers") or []))
    existing_source = str(existing.get("source") or "")
    if existing_numbers == incoming.numbers:
        return "unchanged"
    if is_sample_source(existing_source):
        return "replace_sample"
    return "conflict"
