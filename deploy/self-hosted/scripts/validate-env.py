#!/usr/bin/env python3
"""Fail closed when required deployment configuration is incomplete."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from pathlib import Path
import re
import stat
import sys
from urllib.parse import urlparse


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


def decode_segment(segment: str) -> dict[str, object]:
    padding = "=" * (-len(segment) % 4)
    return json.loads(base64.urlsafe_b64decode(segment + padding))


def validate_api_key(key: str, role: str, secret: str) -> None:
    parts = key.split(".")
    if len(parts) != 3:
        raise ValueError(f"{role} API key is not a three-part JWT")
    payload = decode_segment(parts[1])
    if payload.get("role") != role:
        raise ValueError(f"{role} API key carries the wrong role")
    expected = hmac.new(
        secret.encode(), f"{parts[0]}.{parts[1]}".encode(), hashlib.sha256
    ).digest()
    padding = "=" * (-len(parts[2]) % 4)
    actual = base64.urlsafe_b64decode(parts[2] + padding)
    if not hmac.compare_digest(actual, expected):
        raise ValueError(f"{role} API key does not match JWT_SECRET")


def require_url(name: str, value: str, allow_localhost: bool) -> None:
    parsed = urlparse(value)
    local = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if not parsed.hostname or (parsed.scheme != "https" and not (allow_localhost and local)):
        raise ValueError(f"{name} must be an HTTPS URL")


def main() -> None:
    allow_localhost = "--allow-localhost" in sys.argv[1:]
    if not ENV_FILE.exists():
        raise SystemExit("Missing .env; run ./scripts/generate-env.py first.")

    mode = stat.S_IMODE(ENV_FILE.stat().st_mode)
    if mode & 0o077:
        raise SystemExit(f".env permissions are {mode:o}; require 600 or stricter.")

    values = load_env()
    required = [
        "POSTGRES_PASSWORD",
        "JWT_SECRET",
        "ANON_KEY",
        "SERVICE_ROLE_KEY",
        "SUPABASE_PUBLIC_URL",
        "API_EXTERNAL_URL",
        "SITE_URL",
        "SMTP_ADMIN_EMAIL",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASS",
        "SMTP_SENDER_NAME",
        "FULFILLMENT_ADMIN_SECRET",
        "CHECKOUT_SUCCESS_URL",
        "CHECKOUT_CANCEL_URL",
        "EXPO_PUBLIC_SUPABASE_URL",
        "EXPO_PUBLIC_SUPABASE_ANON_KEY",
    ]
    missing = [name for name in required if not values.get(name) or "REQUIRED" in values[name]]
    if missing:
        raise SystemExit(f"Missing required values: {', '.join(missing)}")

    if not values.get("FULFILLMENT_ADMIN_EMAILS") and not values.get("FULFILLMENT_ADMIN_USER_IDS"):
        raise SystemExit("Set FULFILLMENT_ADMIN_EMAILS or FULFILLMENT_ADMIN_USER_IDS.")

    if len(values["POSTGRES_PASSWORD"]) < 32:
        raise SystemExit("POSTGRES_PASSWORD must contain at least 32 characters.")
    if len(values["JWT_SECRET"]) < 32:
        raise SystemExit("JWT_SECRET must contain at least 32 characters.")
    if len(values["FULFILLMENT_ADMIN_SECRET"]) < 32:
        raise SystemExit("FULFILLMENT_ADMIN_SECRET must contain at least 32 characters.")
    if values["ANON_KEY"] == values["SERVICE_ROLE_KEY"]:
        raise SystemExit("ANON_KEY and SERVICE_ROLE_KEY must differ.")

    try:
        validate_api_key(values["ANON_KEY"], "anon", values["JWT_SECRET"])
        validate_api_key(values["SERVICE_ROLE_KEY"], "service_role", values["JWT_SECRET"])
    except (ValueError, json.JSONDecodeError) as error:
        raise SystemExit(str(error)) from error

    for name in (
        "SUPABASE_PUBLIC_URL",
        "API_EXTERNAL_URL",
        "SITE_URL",
        "CHECKOUT_SUCCESS_URL",
        "CHECKOUT_CANCEL_URL",
        "EXPO_PUBLIC_SUPABASE_URL",
    ):
        try:
            require_url(name, values[name], allow_localhost)
        except ValueError as error:
            raise SystemExit(str(error)) from error

    expected_auth_url = values["SUPABASE_PUBLIC_URL"].rstrip("/") + "/auth/v1"
    if values["API_EXTERNAL_URL"].rstrip("/") != expected_auth_url:
        raise SystemExit(f"API_EXTERNAL_URL must equal {expected_auth_url}.")
    if values["EXPO_PUBLIC_SUPABASE_URL"].rstrip("/") != values["SUPABASE_PUBLIC_URL"].rstrip("/"):
        raise SystemExit("EXPO_PUBLIC_SUPABASE_URL must equal SUPABASE_PUBLIC_URL.")
    if values["EXPO_PUBLIC_SUPABASE_ANON_KEY"] != values["ANON_KEY"]:
        raise SystemExit("EXPO_PUBLIC_SUPABASE_ANON_KEY must equal ANON_KEY.")
    smtp_host = values.get("SMTP_HOST", "")
    if allow_localhost:
        if smtp_host != "127.0.0.1" or values.get("SMTP_PORT") != "2525":
            raise SystemExit(
                "Isolated startup requires SMTP_HOST=127.0.0.1 and SMTP_PORT=2525 with no listener."
            )
        if values.get("ENABLE_EMAIL_AUTOCONFIRM", "").lower() != "true":
            raise SystemExit(
                "Isolated startup requires ENABLE_EMAIL_AUTOCONFIRM=true so signup does not send mail."
            )
    elif smtp_host in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit("Production SMTP_HOST must be a real mail relay, not loopback.")
    if values.get("FUNCTIONS_VERIFY_JWT", "false").lower() != "false":
        raise SystemExit("FUNCTIONS_VERIFY_JWT must remain false for the Stripe webhook.")
    if values.get("POSTGRES_DB") != "postgres":
        raise SystemExit("POSTGRES_DB must remain postgres for the pinned initialization scripts.")
    if values.get("POSTGRES_HOST") != "db" or values.get("POSTGRES_PORT") != "5432":
        raise SystemExit("POSTGRES_HOST=db and POSTGRES_PORT=5432 are required internally.")
    if not values.get("GATEWAY_PORT", "").isdigit():
        raise SystemExit("GATEWAY_PORT must be numeric.")
    for name in ("POSTGRES_DATA_VOLUME", "POSTGRES_CONFIG_VOLUME"):
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]+", values.get(name, "")):
            raise SystemExit(f"{name} must be a non-empty Docker volume name.")

    stripe_values = [values.get("STRIPE_SECRET_KEY", ""), values.get("STRIPE_WEBHOOK_SECRET", "")]
    if any(stripe_values) and not all(stripe_values):
        raise SystemExit("Set both Stripe secrets together, or leave both empty.")

    dtone_values = [
        values.get("DTONE_API_BASE_URL", ""),
        values.get("DTONE_API_USERNAME", ""),
        values.get("DTONE_API_PASSWORD", ""),
    ]
    if any(dtone_values) and not all(dtone_values):
        raise SystemExit("Set all DT One connection values together, or leave all empty.")

    print("Deployment environment validation: PASS")


if __name__ == "__main__":
    main()
