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
PRODUCTION_DATA_VOLUME = "boulio-supabase-postgres-data"
PRODUCTION_CONFIG_VOLUME = "boulio-supabase-postgres-config"
PREPROD_DTONE_BASE_URL = "https://preprod-dvs-api.dtone.com/v1"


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


def env_file_from_args(argv: list[str]) -> Path:
    if "--env-file" in argv:
        return Path(argv[argv.index("--env-file") + 1])
    if "--sandbox" in argv:
        return ROOT / ".env.sandbox"
    return ROOT / ".env"


def load_env(env_file: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in env_file.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        name, separator, value = line.partition("=")
        if not separator:
            raise ValueError(f"Malformed .env line: {raw_line}")
        values[name] = value
    return values


def require_sandbox(values: dict[str, str]) -> None:
    if values.get("ENABLE_ANONYMOUS_USERS", "").lower() != "true":
        raise SystemExit("Sandbox requires ENABLE_ANONYMOUS_USERS=true.")
    if values.get("STRIPE_EXPECTED_LIVEMODE", "").lower() != "false":
        raise SystemExit("Sandbox STRIPE_EXPECTED_LIVEMODE must be false.")
    if values.get("GATEWAY_PORT") != "8010":
        raise SystemExit("Sandbox GATEWAY_PORT must be 8010 so it does not use the production port.")
    for name in ("POSTGRES_DATA_VOLUME", "POSTGRES_CONFIG_VOLUME"):
        if not values.get(name, "").startswith("boulio-sandbox-"):
            raise SystemExit(f"{name} must use the boulio-sandbox- prefix.")
    if values.get("POSTGRES_DATA_VOLUME") == PRODUCTION_DATA_VOLUME:
        raise SystemExit("Sandbox data volume matches the production volume.")
    if values.get("POSTGRES_CONFIG_VOLUME") == PRODUCTION_CONFIG_VOLUME:
        raise SystemExit("Sandbox config volume matches the production volume.")
    for name in (
        "SUPABASE_PUBLIC_URL",
        "API_EXTERNAL_URL",
        "SITE_URL",
        "CHECKOUT_SUCCESS_URL",
        "CHECKOUT_CANCEL_URL",
        "EXPO_PUBLIC_SUPABASE_URL",
    ):
        hostname = urlparse(values[name]).hostname
        if hostname not in {"127.0.0.1", "localhost", "::1"}:
            raise SystemExit(f"{name} must stay on loopback in the sandbox.")

    secret = values.get("STRIPE_SECRET_KEY", "")
    webhook = values.get("STRIPE_WEBHOOK_SECRET", "")
    publishable = values.get("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY", "")
    if secret and not (secret.startswith("sk_test_") or secret.startswith("rk_test_")):
        raise SystemExit("STRIPE_SECRET_KEY must be a Stripe test-mode secret.")
    if webhook and not webhook.startswith("whsec_"):
        raise SystemExit("STRIPE_WEBHOOK_SECRET must be a Stripe webhook signing secret.")
    if publishable and not publishable.startswith("pk_test_"):
        raise SystemExit("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY must be a Stripe test publishable key.")
    for name, value in values.items():
        if "sk_live_" in value or "rk_live_" in value or "pk_live_" in value:
            raise SystemExit(f"{name} contains a live-mode Stripe key prefix.")

    if values.get("DTONE_API_BASE_URL") != PREPROD_DTONE_BASE_URL:
        raise SystemExit("Sandbox DTONE_API_BASE_URL must be the DT One preproduction API.")
    if values.get("DTONE_TRANSACTIONS_PATH") != "/sync/transactions":
        raise SystemExit("Sandbox DTONE_TRANSACTIONS_PATH must be /sync/transactions.")
    if values.get("DTONE_TRANSACTION_LOOKUP_PATH") != "/transactions":
        raise SystemExit("Sandbox DTONE_TRANSACTION_LOOKUP_PATH must be /transactions.")
    username = values.get("DTONE_API_USERNAME", "")
    password = values.get("DTONE_API_PASSWORD", "")
    if bool(username) != bool(password):
        raise SystemExit("Set both DT One preproduction credentials together, or leave both empty.")


def main() -> None:
    sandbox = "--sandbox" in sys.argv[1:]
    allow_localhost = sandbox or "--allow-localhost" in sys.argv[1:]
    env_file = env_file_from_args(sys.argv[1:])
    if not env_file.exists():
        command = "./scripts/generate-env.py --sandbox" if sandbox else "./scripts/generate-env.py"
        raise SystemExit(f"Missing {env_file}; run {command} first.")

    mode = stat.S_IMODE(env_file.stat().st_mode)
    if mode & 0o077:
        raise SystemExit(f"{env_file} permissions are {mode:o}; require 600 or stricter.")

    values = load_env(env_file)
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

    auto_fulfillment = values.get("BOULIO_AUTO_FULFILLMENT", "")
    if auto_fulfillment not in {"", "enabled", "disabled"}:
        raise SystemExit("BOULIO_AUTO_FULFILLMENT must be enabled, disabled, or empty.")
    beta_ids = values.get("BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS", "")
    if any(part and len(part.strip()) < 8 for part in beta_ids.replace(",", " ").split()):
        raise SystemExit("BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS entries look too short.")
    auto_reconcile = values.get("BOULIO_AUTO_RECONCILE", "")
    if auto_reconcile not in {"", "enabled", "disabled"}:
        raise SystemExit("BOULIO_AUTO_RECONCILE must be enabled, disabled, or empty.")
    reconcile_beta_ids = values.get("BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS", "")
    if any(part and len(part.strip()) < 8 for part in reconcile_beta_ids.replace(",", " ").split()):
        raise SystemExit("BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS entries look too short.")
    for name in ("BOULIO_AUTO_FULFILLMENT_MODE", "BOULIO_AUTO_RECONCILE_MODE"):
        if values.get(name, "allowlist") not in {"allowlist", "general"}:
            raise SystemExit(f"{name} must be allowlist or general.")
    if "general" in (values.get("BOULIO_AUTO_FULFILLMENT_MODE"), values.get("BOULIO_AUTO_RECONCILE_MODE")):
        cutoff = values.get("BOULIO_AUTOMATION_GENERAL_CUTOFF", "")
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z", cutoff):
            raise SystemExit("BOULIO_AUTOMATION_GENERAL_CUTOFF must be an explicit UTC timestamp in general mode.")

    stripe_values = [values.get("STRIPE_SECRET_KEY", ""), values.get("STRIPE_WEBHOOK_SECRET", "")]
    if any(stripe_values) and not all(stripe_values):
        raise SystemExit("Set both Stripe secrets together, or leave both empty.")

    if sandbox:
        require_sandbox(values)
    else:
        # Missing or empty stays disabled. Production enables guest checkout
        # only when this value is explicitly true.
        anonymous_users = values.get("ENABLE_ANONYMOUS_USERS", "false").strip().lower()
        if anonymous_users not in {"", "true", "false"}:
            raise SystemExit("ENABLE_ANONYMOUS_USERS must be true, false, or empty.")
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
