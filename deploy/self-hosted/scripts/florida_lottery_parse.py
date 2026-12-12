#!/usr/bin/env python3
"""Pure parsing/normalization for official Florida Lottery Pick 3 / Pick 4 sources.

Official sources used by Phase 04B:

1. Session-labeled history PDFs (preferred for independent Midday/Evening rows):
   https://files.floridalottery.com/exptkt/p3.pdf
   https://files.floridalottery.com/exptkt/p4.pdf
   Each drawing is a separate M/E row. Layout extraction is required because
   plain text extraction column-scrambles these Oracle Reports PDFs.

2. Combined Midday+Evening history PDFs (stable text layout):
   https://files.floridalottery.com/exptkt/pick3_winning-numbers-history.pdf
   https://files.floridalottery.com/exptkt/pick4_winning-numbers-history.pdf
   One calendar row may contain Midday only, or Midday and Evening. Incomplete
   ambiguous bodies are skipped — sessions are never inferred.

FIREBALL stays out of the persisted winning-number array.
"""

from __future__ import annotations

import re
import tempfile
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

FLORIDA_TZ = ZoneInfo("America/New_York")
OFFICIAL_SOURCE_PICK3 = (
    "Florida Lottery official winning numbers history "
    "(https://files.floridalottery.com/exptkt/p3.pdf)"
)
OFFICIAL_SOURCE_PICK4 = (
    "Florida Lottery official winning numbers history "
    "(https://files.floridalottery.com/exptkt/p4.pdf)"
)
OFFICIAL_PICK3_URL = "https://files.floridalottery.com/exptkt/p3.pdf"
OFFICIAL_PICK4_URL = "https://files.floridalottery.com/exptkt/p4.pdf"
OFFICIAL_PICK3_COMBINED_HISTORY_URL = (
    "https://files.floridalottery.com/exptkt/pick3_winning-numbers-history.pdf"
)
OFFICIAL_PICK4_COMBINED_HISTORY_URL = (
    "https://files.floridalottery.com/exptkt/pick4_winning-numbers-history.pdf"
)

# Confirmed on floridalottery.com Pick 3 / Pick 4 game pages.
FLORIDA_MIDDAY_LOCAL = (13, 30)
FLORIDA_EVENING_LOCAL = (21, 45)

FLORIDA_GAMES = ("Pick 3", "Pick 4")
FLORIDA_SESSIONS = ("Midday", "Evening")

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

# Midday-only: digits + optional FB, with no second session body.
MIDDAY_ONLY_BODY_RE = {
    3: re.compile(
        r"""
        ^\s*
        (?P<m0>\d)\s*-\s*(?P<m1>\d)\s*-\s*(?P<m2>\d)
        (?:\s+FB\s+(?P<mfb>\d))?
        \s*$
        """,
        re.VERBOSE,
    ),
    4: re.compile(
        r"""
        ^\s*
        (?P<m0>\d)\s*-\s*(?P<m1>\d)\s*-\s*(?P<m2>\d)\s*-\s*(?P<m3>\d)
        (?:\s+FB\s+(?P<mfb>\d))?
        \s*$
        """,
        re.VERBOSE,
    ),
}

# Complete Midday + Evening on one combined-history row.
MIDDAY_EVENING_BODY_RE = {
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

    def identity(self) -> tuple[str, str, str, str]:
        return (self.state, self.game, self.draw, self.result_date.isoformat())

    def as_row(self) -> dict[str, object]:
        return {
            "state": self.state,
            "game": self.game,
            "draw": self.draw,
            "result_date": self.result_date.isoformat(),
            "numbers": list(self.numbers),
            "source": self.source,
        }


@dataclass(frozen=True)
class ParseConflict:
    game: str
    draw: str
    result_date: date
    first: tuple[str, ...]
    second: tuple[str, ...]


@dataclass(frozen=True)
class ParseOutcome:
    results: list[FloridaDrawResult]
    conflicts: list[ParseConflict]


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


def parse_official_draw_date(raw: str, *, today: date | None = None) -> date:
    month_s, day_s, year_s = raw.strip().split("/")
    month = int(month_s)
    day = int(day_s)
    year = int(year_s)
    if year < 100:
        # Florida Pick history begins in 1988.
        year = 1900 + year if year >= 88 else 2000 + year
    parsed = date(year, month, day)
    today = today or datetime.now(FLORIDA_TZ).date()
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


def _append_unique(
    *,
    game: str,
    draw: str,
    result_date: date,
    numbers: tuple[str, ...],
    fireball: str | None,
    source: str,
    by_key: dict[tuple[str, str, str], FloridaDrawResult],
    conflicts: list[ParseConflict],
    conflicted_keys: set[tuple[str, str, str]],
) -> None:
    key = (result_date.isoformat(), draw, game)
    if key in conflicted_keys:
        # Already excluded from publishable output; never reintroduce either value.
        return
    incoming = FloridaDrawResult(
        state="Florida",
        game=game,
        draw=validate_session(draw),
        result_date=result_date,
        numbers=numbers,
        fireball=fireball,
        source=source,
    )
    existing = by_key.get(key)
    if existing is None:
        by_key[key] = incoming
        return
    if existing.numbers == incoming.numbers and existing.fireball == incoming.fireball:
        return
    conflicts.append(
        ParseConflict(
            game=game,
            draw=draw,
            result_date=result_date,
            first=existing.numbers,
            second=incoming.numbers,
        )
    )
    # Exclude the whole drawing identity — never publish either conflicting value.
    conflicted_keys.add(key)
    by_key.pop(key, None)


def parse_history_text(game: str, text: str) -> list[FloridaDrawResult]:
    """Parse combined-history text. Raises on empty/unusable payloads."""
    outcome = parse_history_text_outcome(game, text)
    if outcome.conflicts:
        raise ValueError(
            f"conflicting official {game} rows in source payload: "
            + ", ".join(
                f"{c.result_date.isoformat()} {c.draw} {''.join(c.first)}!={''.join(c.second)}"
                for c in outcome.conflicts[:5]
            )
        )
    return outcome.results


def parse_history_text_outcome(game: str, text: str) -> ParseOutcome:
    if game not in {"Pick 3", "Pick 4"}:
        raise ValueError(f"unsupported Florida game: {game}")
    if not text or not text.strip():
        raise ValueError("empty official source response")

    digit_count = digit_count_for_game(game)
    complete_re = MIDDAY_EVENING_BODY_RE[digit_count]
    midday_only_re = MIDDAY_ONLY_BODY_RE[digit_count]
    source = official_source_for_game(game)
    by_key: dict[tuple[str, str, str], FloridaDrawResult] = {}
    conflicts: list[ParseConflict] = []
    conflicted_keys: set[tuple[str, str, str]] = set()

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
            continue
        body = match.group("body")
        complete = complete_re.match(body)
        midday_only = None if complete else midday_only_re.match(body)
        if not complete and not midday_only:
            # Ambiguous/truncated/malformed body — never invent a session.
            continue

        body_match = complete or midday_only
        assert body_match is not None
        midday_nums = validate_numbers(game, [body_match.group(f"m{i}") for i in range(digit_count)])
        midday_fb = validate_fireball(body_match.group("mfb"))
        _append_unique(
            game=game,
            draw="Midday",
            result_date=result_date,
            numbers=midday_nums,
            fireball=midday_fb,
            source=source,
            by_key=by_key,
            conflicts=conflicts,
            conflicted_keys=conflicted_keys,
        )
        if complete:
            evening_nums = validate_numbers(
                game, [complete.group(f"e{i}") for i in range(digit_count)]
            )
            evening_fb = validate_fireball(complete.group("efb"))
            _append_unique(
                game=game,
                draw="Evening",
                result_date=result_date,
                numbers=evening_nums,
                fireball=evening_fb,
                source=source,
                by_key=by_key,
                conflicts=conflicts,
                conflicted_keys=conflicted_keys,
            )

    results = sorted(
        by_key.values(),
        key=lambda row: (row.result_date, 0 if row.draw == "Midday" else 1),
        reverse=True,
    )
    if not results:
        raise ValueError(f"no parseable {game} draws found in official source text")
    return ParseOutcome(results=results, conflicts=conflicts)


def _pdf_tokens(data: bytes) -> list[tuple[int, float, float, str]]:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise RuntimeError("pypdf is required to parse Florida session-labeled PDFs") from exc

    tokens: list[tuple[int, float, float, str]] = []
    with tempfile.NamedTemporaryFile(suffix=".pdf") as handle:
        handle.write(data)
        handle.flush()
        reader = PdfReader(handle.name)
        for page_index, page in enumerate(reader.pages):
            def visitor(text, cm, tm, font_dict, font_size, pi=page_index):  # noqa: ANN001
                value = (text or "").strip()
                if not value:
                    return
                tokens.append((pi, float(tm[4]), float(tm[5]), value))

            page.extract_text(visitor_text=visitor)
    return tokens


def _column_index(x: float) -> int:
    if x < 180:
        return 0
    if x < 360:
        return 1
    return 2


def parse_session_labeled_pdf(game: str, data: bytes) -> ParseOutcome:
    """Parse p3.pdf / p4.pdf using positioned tokens so Midday can arrive alone."""
    if game not in {"Pick 3", "Pick 4"}:
        raise ValueError(f"unsupported Florida game: {game}")
    if not data:
        raise ValueError("empty official PDF")
    if not data.startswith(b"%PDF"):
        raise ValueError("official source did not return a PDF")

    digit_count = digit_count_for_game(game)
    source = official_source_for_game(game)
    tokens = _pdf_tokens(data)
    by_page_column: dict[tuple[int, int], list[tuple[float, float, str]]] = {}
    for page_index, x, y, text in tokens:
        by_page_column.setdefault((page_index, _column_index(x)), []).append((x, y, text))

    by_key: dict[tuple[str, str, str], FloridaDrawResult] = {}
    conflicts: list[ParseConflict] = []
    conflicted_keys: set[tuple[str, str, str]] = set()
    today = datetime.now(FLORIDA_TZ).date()

    for items in by_page_column.values():
        dates = [
            (x, y, text)
            for x, y, text in items
            if text.count("/") == 2 and text.replace("/", "").isdigit()
        ]
        for _dx, dy, date_text in dates:
            nearby = sorted(
                ((x, y, text) for x, y, text in items if abs(y - dy) <= 1.5),
                key=lambda row: row[0],
            )
            texts = [text for _x, _y, text in nearby]
            session = None
            for text in texts:
                if text == "M":
                    session = "Midday"
                    break
                if text == "E":
                    session = "Evening"
                    break
            if session is None:
                continue
            digit_tokens = [text for text in texts if text.isdigit() and len(text) == 1]
            if len(digit_tokens) < digit_count:
                continue
            try:
                result_date = parse_official_draw_date(date_text, today=today)
                numbers = validate_numbers(game, digit_tokens[:digit_count])
                fireball = validate_fireball(
                    digit_tokens[digit_count] if len(digit_tokens) > digit_count else None
                )
            except ValueError:
                continue
            _append_unique(
                game=game,
                draw=session,
                result_date=result_date,
                numbers=numbers,
                fireball=fireball,
                source=source,
                by_key=by_key,
                conflicts=conflicts,
                conflicted_keys=conflicted_keys,
            )

    results = sorted(
        by_key.values(),
        key=lambda row: (row.result_date, 0 if row.draw == "Midday" else 1),
        reverse=True,
    )
    if not results:
        raise ValueError(f"no parseable {game} draws found in session-labeled PDF")
    return ParseOutcome(results=results, conflicts=conflicts)


def florida_evening_passed(now: datetime) -> bool:
    local = now.astimezone(FLORIDA_TZ)
    return (local.hour, local.minute) >= FLORIDA_EVENING_LOCAL


def florida_midday_passed(now: datetime) -> bool:
    local = now.astimezone(FLORIDA_TZ)
    return (local.hour, local.minute) >= FLORIDA_MIDDAY_LOCAL


def previous_completed_calendar_days(
    *,
    days: int,
    now: datetime | None = None,
) -> list[date]:
    """Return the previous N fully completed Florida calendar drawing days.

    A calendar day is complete only after the Evening drawing time has passed in
    America/New_York. This is schedule-based, not “whichever dates happen to
    already have complete official rows.”
    """
    if days < 1:
        raise ValueError("days must be >= 1")
    now = (now or datetime.now(FLORIDA_TZ)).astimezone(FLORIDA_TZ)
    today = now.date()
    last_completed = today if florida_evening_passed(now) else today - timedelta(days=1)
    return [last_completed - timedelta(days=offset) for offset in range(days)]


def expected_florida_slots(days: list[date]) -> list[tuple[date, str, str]]:
    """Nominal Florida slots: each day × Midday/Evening × Pick 3/Pick 4."""
    slots: list[tuple[date, str, str]] = []
    for day in days:
        for draw in FLORIDA_SESSIONS:
            for game in FLORIDA_GAMES:
                slots.append((day, draw, game))
    return slots


def due_sessions_for_date(day: date, now: datetime) -> list[str]:
    """Sessions whose official draw time has already passed for `day`."""
    local = now.astimezone(FLORIDA_TZ)
    today = local.date()
    if day < today:
        return list(FLORIDA_SESSIONS)
    if day > today:
        return []
    due: list[str] = []
    if florida_midday_passed(local):
        due.append("Midday")
    if florida_evening_passed(local):
        due.append("Evening")
    return due


def recent_recovery_slots(
    *,
    lookback_days: int,
    now: datetime | None = None,
) -> list[tuple[date, str, str]]:
    """Bounded recent window of due Florida slots for missed-result recovery."""
    if lookback_days < 0:
        raise ValueError("lookback_days must be >= 0")
    now = (now or datetime.now(FLORIDA_TZ)).astimezone(FLORIDA_TZ)
    today = now.date()
    slots: list[tuple[date, str, str]] = []
    for offset in range(0, lookback_days + 1):
        day = today - timedelta(days=offset)
        for draw in due_sessions_for_date(day, now):
            for game in FLORIDA_GAMES:
                slots.append((day, draw, game))
    return slots


def filter_completed_days(
    results: list[FloridaDrawResult],
    *,
    completed_days: int,
    now: datetime | None = None,
) -> list[FloridaDrawResult]:
    """Legacy helper retained for tests: filter to schedule-complete calendar days."""
    target_days = set(previous_completed_calendar_days(days=completed_days, now=now))
    return [row for row in results if row.result_date in target_days]


def expected_session_for_now(now: datetime | None = None) -> str | None:
    """Return Midday/Evening when inside a post-draw publish window, else None."""
    now = (now or datetime.now(FLORIDA_TZ)).astimezone(FLORIDA_TZ)
    minutes = now.hour * 60 + now.minute
    midday = FLORIDA_MIDDAY_LOCAL[0] * 60 + FLORIDA_MIDDAY_LOCAL[1]
    evening = FLORIDA_EVENING_LOCAL[0] * 60 + FLORIDA_EVENING_LOCAL[1]
    if midday <= minutes <= midday + 45:
        return "Midday"
    if evening <= minutes <= evening + 45:
        return "Evening"
    return None


def timer_oncalendar_expressions() -> list[str]:
    """Timezone-qualified OnCalendar expressions for systemd timers."""
    return [
        "*-*-* 13:32:00 America/New_York",
        "*-*-* 13:35:00 America/New_York",
        "*-*-* 13:38:00 America/New_York",
        "*-*-* 13:41:00 America/New_York",
        "*-*-* 13:45:00 America/New_York",
        "*-*-* 21:47:00 America/New_York",
        "*-*-* 21:50:00 America/New_York",
        "*-*-* 21:53:00 America/New_York",
        "*-*-* 21:56:00 America/New_York",
        "*-*-* 22:00:00 America/New_York",
    ]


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
    if is_sample_source(existing_source):
        # Matching digits still need official provenance for beta trust.
        return "replace_sample"
    if existing_numbers == incoming.numbers:
        return "unchanged"
    return "conflict"


def conflict_slots(conflicts: list[ParseConflict]) -> list[tuple[date, str, str]]:
    return [(item.result_date, item.draw, item.game) for item in conflicts]


def coverage_report(
    *,
    expected: list[tuple[date, str, str]],
    available: list[FloridaDrawResult],
    persist_stats: dict[str, object] | None = None,
    conflicted: list[tuple[date, str, str]] | None = None,
    failed_writes: list[tuple[date, str, str]] | None = None,
) -> dict[str, object]:
    """Report coverage. Conflicted and failed-write slots never count as verified."""
    available_map = {
        (row.result_date, row.draw, row.game): row for row in available
    }
    stats = persist_stats or {}
    conflicted_set = set(conflicted or [])
    conflicted_set.update(stats.get("conflict_slots") or [])
    failed_set = set(failed_writes or [])
    failed_set.update(stats.get("failed_slots") or [])

    verified = [
        slot
        for slot in expected
        if slot in available_map and slot not in conflicted_set and slot not in failed_set
    ]
    missing = [
        slot
        for slot in expected
        if slot not in available_map and slot not in conflicted_set and slot not in failed_set
    ]
    conflict_count = len({slot for slot in expected if slot in conflicted_set})
    if not conflicted_set:
        conflict_count = int(stats.get("conflicts") or 0)
    failed_count = len({slot for slot in expected if slot in failed_set})
    if not failed_set:
        failed_count = int(stats.get("failed") or 0)

    return {
        "expected_slots": len(expected),
        "verified_slots": len(verified),
        "missing_slots": [
            {
                "result_date": day.isoformat(),
                "draw": draw,
                "game": game,
            }
            for day, draw, game in missing
        ],
        "conflicting_slots": conflict_count,
        "failed_writes": failed_count,
        "complete": (
            len(verified) == len(expected)
            and conflict_count == 0
            and failed_count == 0
            and not missing
        ),
    }
