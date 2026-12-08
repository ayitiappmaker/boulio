#!/usr/bin/env python3
"""Read selected raw values from .env without evaluating shell syntax."""

from __future__ import annotations

from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = ROOT / ".env"


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        name, separator, value = line.partition("=")
        if not separator:
            raise ValueError(f"Malformed .env line: {raw_line}")
        values[name] = value
    return values


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(f"Usage: {Path(sys.argv[0]).name} NAME")
    if not ENV_FILE.exists():
        raise SystemExit(f"Missing {ENV_FILE}")

    name = sys.argv[1]
    value = load_env().get(name)
    if value is None:
        raise SystemExit(f"{name} is not set in {ENV_FILE}")
    if "\x00" in value or "\n" in value or "\r" in value:
        raise SystemExit(f"{name} contains an unsupported control character")
    print(value)


if __name__ == "__main__":
    main()
