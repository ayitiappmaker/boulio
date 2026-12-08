#!/usr/bin/env python3
"""Create a mode-0600 deployment environment with fresh local secrets."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import time


ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / ".env.example"
OUTPUT = ROOT / ".env"


def b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def api_key(jwt_secret: str, role: str) -> str:
    now = int(time.time())
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = b64url(
        json.dumps(
            {
                "role": role,
                "iss": "supabase",
                "iat": now - 60,
                "exp": now + (10 * 365 * 24 * 60 * 60),
            },
            separators=(",", ":"),
        ).encode()
    )
    signature = b64url(
        hmac.new(jwt_secret.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest()
    )
    return f"{header}.{payload}.{signature}"


def replace_value(contents: str, name: str, value: str) -> str:
    prefix = f"{name}="
    lines = contents.splitlines()
    for index, line in enumerate(lines):
        if line.startswith(prefix):
            lines[index] = f"{prefix}{value}"
            return "\n".join(lines) + "\n"
    raise RuntimeError(f"{name} is missing from {TEMPLATE}")


def main() -> None:
    if OUTPUT.exists():
        raise SystemExit(f"Refusing to overwrite {OUTPUT}; move it aside explicitly first.")

    jwt_secret = secrets.token_hex(32)
    generated = {
        "POSTGRES_PASSWORD": secrets.token_urlsafe(48),
        "JWT_SECRET": jwt_secret,
        "ANON_KEY": api_key(jwt_secret, "anon"),
        "SERVICE_ROLE_KEY": api_key(jwt_secret, "service_role"),
        "FULFILLMENT_ADMIN_SECRET": secrets.token_urlsafe(48),
    }
    generated["EXPO_PUBLIC_SUPABASE_ANON_KEY"] = generated["ANON_KEY"]

    contents = TEMPLATE.read_text(encoding="utf-8")
    for name, value in generated.items():
        contents = replace_value(contents, name, value)

    descriptor = os.open(OUTPUT, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as file:
        file.write(contents)

    print(f"Created {OUTPUT} with mode 0600.")
    print("Set the REQUIRED URLs, SMTP settings, and administrator allowlist before startup.")
    print("Stripe and DT One values may remain empty until those integrations are enabled.")


if __name__ == "__main__":
    main()
