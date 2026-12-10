#!/usr/bin/env python3
"""Check GoTrue rate limits and rejection of client-supplied IP headers.

--static checks the committed Compose and Envoy configuration only.
Without that flag, the script also calls a loopback gateway. The live run is
for an isolated stack with email autoconfirm enabled and no SMTP listener.
Spoofed-header checks run from the database container so Envoy sees a peer
other than Docker's host proxy. Do not run it against production, and do not
print tokens, passwords, or API keys.
"""

from __future__ import annotations

import base64
import http.client
import json
from pathlib import Path
import socket
import subprocess
import sys
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]
COMPOSE = ROOT / "docker-compose.yml"
ENVOY = ROOT / "envoy" / "envoy.template.yaml"
ENV_FILE = ROOT / ".env"
GATEWAY_HOST = "127.0.0.1"
GATEWAY_PORT = 8000
PROXY_SOURCE = "127.0.0.1"
DIRECT_CONTAINER = "boulio-supabase-db"
ENTRYPOINT = ROOT / "envoy" / "docker-entrypoint.sh"
TOKEN_RATE = 2.0
OTP_RATE = 0.4

EXPECTED_AUTH_ENV = {
    "GOTRUE_RATE_LIMIT_HEADER": "X-Boulio-Client-IP",
    "GOTRUE_RATE_LIMIT_OTP": "120",
    "GOTRUE_RATE_LIMIT_VERIFY": "120",
    "GOTRUE_RATE_LIMIT_TOKEN_REFRESH": "600",
    "GOTRUE_RATE_LIMIT_EMAIL_SENT": "600",
    "GOTRUE_RATE_LIMIT_SMS_SENT": "30",
    "GOTRUE_RATE_LIMIT_ANONYMOUS_USERS": "30",
    "GOTRUE_SECURITY_SB_FORWARDED_FOR_ENABLED": "false",
    "GOTRUE_PASSWORD_MIN_LENGTH": "12",
    "GOTRUE_EXTERNAL_PHONE_ENABLED": "false",
}


class BoundConnection(http.client.HTTPConnection):
    def __init__(self, source: str, host: str, port: int, timeout: float) -> None:
        super().__init__(host, port, timeout=timeout)
        self._source = source

    def connect(self) -> None:
        self.sock = socket.create_connection(
            (self.host, self.port), self.timeout, (self._source, 0)
        )


def fail(message: str) -> None:
    raise SystemExit(f"FAIL {message}")


def require(condition: bool, message: str) -> None:
    if not condition:
        fail(message)


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        name, separator, value = line.partition("=")
        if not separator:
            raise ValueError("Malformed .env line")
        values[name] = value
    return values


def check_static() -> None:
    compose = COMPOSE.read_text(encoding="utf-8")
    envoy = ENVOY.read_text(encoding="utf-8")
    for name, value in EXPECTED_AUTH_ENV.items():
        require(f'{name}: "{value}"' in compose, f"compose is missing {name}={value}")
    require('127.0.0.1:${GATEWAY_PORT:-8000}:8000/tcp' in compose, "gateway is not loopback-only")
    require("skip_xff_append: true" in envoy, "Envoy still appends X-Forwarded-For")
    require('CLIENT_IP_HEADER = "x-boulio-client-ip"' in envoy, "Envoy client IP header changed")
    for header in (
        "x-forwarded-for",
        "x-real-ip",
        "cf-connecting-ip",
        "true-client-ip",
        "x-client-ip",
        "forwarded",
        "sb-forwarded-for",
    ):
        require(f'"{header}"' in envoy, f"Envoy does not strip {header}")
    require('["127.0.0.1"] = true' in envoy and '["::1"] = true' in envoy, "loopback proxy peers changed")
    require('["${BOULIO_PROXY_PEER}"] = true' in envoy, "compose gateway peer is not trusted")
    require("PROXY_PEERS[peer] == true" in envoy, "trusted proxy check changed")
    require("downstreamDirectRemoteAddress" in envoy, "Envoy is not using the direct TCP peer")
    entrypoint = ENTRYPOINT.read_text(encoding="utf-8")
    require("${BOULIO_PROXY_PEER}" in entrypoint, "entrypoint does not set the proxy peer")
    require("/proc/net/route" in entrypoint, "entrypoint does not discover the compose gateway")
    require("max_tokens: 600" in envoy and "stat_prefix: auth_rate_limit" in envoy, "protected auth backstop changed")
    require("max_tokens: 180" in envoy and "stat_prefix: auth_open_rate_limit" in envoy, "open auth backstop changed")
    require(
        "stat_prefix: public_data_request_rate_limit" in envoy and "max_tokens: 30" in envoy,
        "public request-code limit changed",
    )
    require("GOTRUE_RATE_LIMIT_HEADER: \"X-Forwarded-For\"" not in compose, "GoTrue is keyed on X-Forwarded-For")
    require(
        "GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED: ${ENABLE_ANONYMOUS_USERS:-false}" in compose,
        "anonymous authentication does not default off",
    )
    require(
        'GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED: "true"' not in compose,
        "anonymous authentication is activated in the committed compose file",
    )
    example = (ROOT / ".env.example").read_text(encoding="utf-8")
    require("ENABLE_ANONYMOUS_USERS=false" in example, "example environment activates anonymous authentication")
    require("GOTRUE_EXTERNAL_PHONE_ENABLED" in compose, "phone authentication setting is missing")
    print("PASS static configuration")


def docker_env(name: str) -> str:
    for command in (
        ["docker", "exec", "boulio-supabase-auth", "printenv", name],
        ["sudo", "docker", "exec", "boulio-supabase-auth", "printenv", name],
    ):
        result = subprocess.run(command, check=False, capture_output=True, text=True)
        if result.returncode == 0:
            return result.stdout.strip()
    fail(f"could not read {name} from the auth container")
    return ""


def check_container_env() -> None:
    for name, value in EXPECTED_AUTH_ENV.items():
        actual = docker_env(name)
        require(actual == value, f"auth container {name} is {actual!r}")
    print("PASS auth container rate-limit environment")


def docker_exec(script: str) -> subprocess.CompletedProcess[str]:
    for command in (
        ["docker", "exec", "-i", DIRECT_CONTAINER, "sh", "-s"],
        ["sudo", "docker", "exec", "-i", DIRECT_CONTAINER, "sh", "-s"],
    ):
        result = subprocess.run(command, input=script, capture_output=True, text=True, check=False)
        if result.returncode == 0 or "curl:" in result.stderr or result.stdout.startswith("HTTP/"):
            return result
    return result


def safe_header(name: str, value: str) -> str:
    allowed = {
        "x-boulio-client-ip",
        "x-forwarded-for",
        "x-real-ip",
        "cf-connecting-ip",
        "true-client-ip",
        "x-client-ip",
        "forwarded",
        "sb-forwarded-for",
    }
    if name.lower() not in allowed:
        fail(f"refusing to send unexpected header {name}")
    if any(character in value for character in "\"'\n\r$`"):
        fail(f"refusing unsafe header value for {name}")
    return f'--header "{name}: {value}"'


def container_series(
    method: str,
    path: str,
    body: dict[str, object],
    anon_key: str,
    attempts: int,
    extra_headers: dict[str, str] | None = None,
    vary_client_list: bool = False,
) -> list[tuple[int, str | None, bool]]:
    payload = json.dumps(body).encode("utf-8")
    header_args = " ".join(safe_header(name, value) for name, value in (extra_headers or {}).items())
    vary = 'spoof="198.51.100.${i},203.0.113.9"\n  vary_arg="--header X-Boulio-Client-IP:${spoof}"'
    if not vary_client_list:
        vary = 'vary_arg='
    script = "\n".join(
        [
            "set -eu",
            f"key=$(printf '%s' '{base64.b64encode(anon_key.encode()).decode()}' | base64 -d)",
            f"body=$(printf '%s' '{base64.b64encode(payload).decode()}' | base64 -d)",
            "i=0",
            f'while [ "$i" -lt {attempts} ]; do',
            f"  {vary}",
            "  headers=$(mktemp)",
            "  response=$(curl --silent --show-error --dump-header \"$headers\""
            f" --request {method} --url \"http://gateway:8000{path}\""
            " --header \"content-type: application/json\""
            " --header \"accept: application/json\""
            " --header \"apikey: $key\" --header \"authorization: Bearer $key\""
            f" {header_args} $vary_arg --data \"$body\")",
            "  status=$(awk 'NR==1 { print $2 }' \"$headers\")",
            "  code=$(printf '%s' \"$response\" | sed -n 's/.*\"error_code\":\"\\([^\"]*\\)\".*/\\1/p')",
            "  local_limit=0",
            "  if grep -qi 'x-local-rate-limit: true' \"$headers\"; then local_limit=1; fi",
            "  rm -f \"$headers\"",
            "  printf '%s %s %s\\n' \"$status\" \"${code:-none}\" \"$local_limit\"",
            "  i=$((i + 1))",
            "done",
        ]
    )
    result = docker_exec(script)
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()
        safe = detail[-1] if detail else "container request failed"
        fail(f"direct peer request failed: {safe}")
    rows: list[tuple[int, str | None, bool]] = []
    for line in result.stdout.splitlines():
        status_text, code, flag = line.split()
        rows.append((int(status_text), None if code == "none" else code, flag == "1"))
    if len(rows) != attempts:
        fail(f"direct peer returned {len(rows)} results")
    return rows


def request(
    method: str,
    path: str,
    body: dict[str, object] | None,
    source: str,
    anon_key: str,
    extra_headers: dict[str, str] | None = None,
    via: str = "proxy",
) -> tuple[int, str | None, bool, dict[str, object]]:
    del via
    payload = None if body is None else json.dumps(body).encode("utf-8")
    headers = {
        "apikey": anon_key,
        "authorization": f"Bearer {anon_key}",
        "content-type": "application/json",
        "accept": "application/json",
    }
    if extra_headers:
        headers.update(extra_headers)
    connection = BoundConnection(source, GATEWAY_HOST, GATEWAY_PORT, timeout=10)
    try:
        connection.request(method, path, body=payload, headers=headers)
        response = connection.getresponse()
        raw = response.read()
        status = response.status
        local_limited = response.getheader("x-local-rate-limit") == "true"
    finally:
        connection.close()

    parsed: dict[str, object] = {}
    error_code = None
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        data = None
    if isinstance(data, dict):
        parsed = data
        code = data.get("error_code")
        if isinstance(code, str):
            error_code = code
    return status, error_code, local_limited, parsed


def reject_gateway_limit(name: str, local_limited: bool) -> None:
    require(not local_limited, f"{name} was limited by the Envoy instance bucket")


def burst(
    name: str,
    method: str,
    path: str,
    body: dict[str, object],
    source: str,
    anon_key: str,
    attempts: int,
    rate_per_second: float,
    extra_headers: dict[str, str] | None = None,
    vary_header: str | None = None,
    via: str = "proxy",
) -> None:
    started = time.monotonic()
    statuses: list[int] = []
    if via == "direct":
        for status, code, local_limited in container_series(
            method, path, body, anon_key, attempts, extra_headers, vary_header is not None
        ):
            reject_gateway_limit(name, local_limited)
            if status == 429:
                require(code == "over_request_rate_limit", f"{name} 429 error_code was {code}")
            statuses.append(status)
    else:
        for index in range(attempts):
            headers = dict(extra_headers or {})
            if vary_header is not None:
                headers["X-Boulio-Client-IP"] = f"198.51.100.{index},203.0.113.9"
            status, code, local_limited, _ = request(method, path, body, source, anon_key, headers)
            reject_gateway_limit(name, local_limited)
            if status == 429:
                require(code == "over_request_rate_limit", f"{name} 429 error_code was {code}")
            statuses.append(status)
    elapsed = time.monotonic() - started
    allowed = sum(status != 429 for status in statuses)
    ceiling = 30 + (elapsed * rate_per_second) + 3
    require(statuses[0] != 429, f"{name} rejected the first request")
    require(429 in statuses, f"{name} never returned 429")
    require(allowed <= ceiling, f"{name} allowed {allowed} requests in {elapsed:.2f}s")
    require(
        ceiling < attempts,
        f"{name} took {elapsed:.2f}s, too slow to prove the limit",
    )
    first = statuses.index(429) + 1
    print(f"PASS {name}: first 429 at request {first}, allowed {allowed} in {elapsed:.2f}s")


def mostly_limited(
    name: str,
    method: str,
    path: str,
    body: dict[str, object],
    source: str,
    anon_key: str,
    extra_headers: dict[str, str],
    via: str = "proxy",
) -> None:
    limited = 0
    if via == "direct":
        rows = container_series(method, path, body, anon_key, 10, extra_headers)
    else:
        rows = []
        for _ in range(10):
            status, code, local_limited, _ = request(method, path, body, source, anon_key, extra_headers)
            rows.append((status, code, local_limited))
    for status, code, local_limited in rows:
        reject_gateway_limit(name, local_limited)
        if status == 429:
            require(code == "over_request_rate_limit", f"{name} 429 error_code was {code}")
            limited += 1
    require(limited >= 8, f"{name} returned 429 for {limited} of 10 requests")
    print(f"PASS {name}: {limited} of 10 stayed limited")


def require_not_limited(
    name: str,
    method: str,
    path: str,
    body: dict[str, object] | None,
    source: str,
    anon_key: str,
    extra_headers: dict[str, str] | None = None,
    via: str = "proxy",
) -> tuple[int, str | None, dict[str, object]]:
    status, code, local_limited, parsed = request(method, path, body, source, anon_key, extra_headers, via)
    reject_gateway_limit(name, local_limited)
    require(status != 429, f"{name} returned 429")
    print(f"PASS {name}: HTTP {status}")
    return status, code, parsed


def string_field(parsed: dict[str, object], name: str) -> str | None:
    value = parsed.get(name)
    if isinstance(value, str) and value:
        return value
    return None


def check_live() -> None:
    if not ENV_FILE.exists():
        fail("live check needs deploy/self-hosted/.env")

    values = load_env()
    anon_key = values.get("ANON_KEY", "")
    require(bool(anon_key), "ANON_KEY is empty")
    require(values.get("ENABLE_EMAIL_AUTOCONFIRM", "").lower() == "true", "live check requires autoconfirm")
    check_container_env()

    health = BoundConnection(PROXY_SOURCE, GATEWAY_HOST, GATEWAY_PORT, timeout=5)
    health.request("GET", "/healthz")
    health_response = health.getresponse()
    health_status = health_response.status
    health_response.read()
    health.close()
    require(health_status == 200, f"/healthz returned {health_status}")
    print("PASS gateway health")

    password = f"isolated-{uuid.uuid4().hex}"
    email = f"rate-limit-{uuid.uuid4().hex}@example.com"
    client = {"X-Boulio-Client-IP": "203.0.113.40"}
    status, code, parsed = require_not_limited(
        "signup session",
        "POST",
        "/auth/v1/signup",
        {"email": email, "password": password},
        PROXY_SOURCE,
        anon_key,
        client,
    )
    require(status == 200, f"signup session returned {status} {code}")
    refresh = string_field(parsed, "refresh_token")
    require(string_field(parsed, "access_token") is not None, "signup session did not return an access token")
    require(refresh is not None, "signup session did not return a refresh token")
    status, code, parsed = require_not_limited(
        "password login",
        "POST",
        "/auth/v1/token?grant_type=password",
        {"email": email, "password": password},
        PROXY_SOURCE,
        anon_key,
        client,
    )
    require(status == 200, f"password login returned {status} {code}")
    refresh = string_field(parsed, "refresh_token") or refresh
    status, code, parsed = require_not_limited(
        "session refresh",
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        {"refresh_token": refresh},
        PROXY_SOURCE,
        anon_key,
        client,
    )
    require(status == 200, f"session refresh returned {status} {code}")
    require(string_field(parsed, "access_token") is not None, "session refresh did not return an access token")

    invalid_login = {"email": "nobody@example.com", "password": password}
    burst(
        "comma-separated client header shares one bucket",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        48,
        TOKEN_RATE,
        vary_header="discarded",
    )
    burst(
        "password login",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        48,
        TOKEN_RATE,
        {"X-Boulio-Client-IP": "203.0.113.10"},
    )
    require_not_limited(
        "independent login bucket",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        {"X-Boulio-Client-IP": "203.0.113.11"},
    )
    mostly_limited(
        "forwarded-for does not replace the trusted client",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        {
            "X-Boulio-Client-IP": "203.0.113.10",
            "X-Forwarded-For": "198.51.100.77",
            "X-Real-IP": "198.51.100.78",
            "CF-Connecting-IP": "198.51.100.79",
            "Sb-Forwarded-For": "198.51.100.80",
        },
    )

    short_signup = {"email": "nobody@example.com", "password": "short-pw"}
    status, code, _ = require_not_limited(
        "12-character password rejection",
        "POST",
        "/auth/v1/signup",
        short_signup,
        PROXY_SOURCE,
        anon_key,
        {"X-Boulio-Client-IP": "203.0.113.20"},
    )
    require(status == 422, f"short password returned {status} {code}")
    burst(
        "signup",
        "POST",
        "/auth/v1/signup",
        short_signup,
        PROXY_SOURCE,
        anon_key,
        40,
        OTP_RATE,
        {"X-Boulio-Client-IP": "203.0.113.20"},
    )
    require_not_limited(
        "signup limit does not block login",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        {"X-Boulio-Client-IP": "203.0.113.20"},
    )

    fresh_refresh = {"X-Boulio-Client-IP": "203.0.113.31"}
    status, code, _ = require_not_limited(
        "invalid refresh before its limit",
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        {"refresh_token": "not-a-refresh-token"},
        PROXY_SOURCE,
        anon_key,
        fresh_refresh,
    )
    require(status != 200, f"invalid refresh succeeded with {status} {code}")
    burst(
        "shared login and refresh bucket",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        48,
        TOKEN_RATE,
        {"X-Boulio-Client-IP": "203.0.113.30"},
    )
    mostly_limited(
        "refresh uses the login bucket",
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        {"refresh_token": "not-a-refresh-token"},
        PROXY_SOURCE,
        anon_key,
        {"X-Boulio-Client-IP": "203.0.113.30"},
    )

    recovery = {"email": "nobody@example.com"}
    burst(
        "password recovery",
        "POST",
        "/auth/v1/recover",
        recovery,
        PROXY_SOURCE,
        anon_key,
        40,
        OTP_RATE,
        {"X-Boulio-Client-IP": "203.0.113.50"},
    )
    burst(
        "confirmation resend",
        "POST",
        "/auth/v1/resend",
        {"email": "nobody@example.com", "type": "signup"},
        PROXY_SOURCE,
        anon_key,
        40,
        OTP_RATE,
        {"X-Boulio-Client-IP": "203.0.113.51"},
    )
    burst(
        "token verification",
        "POST",
        "/auth/v1/verify",
        {"type": "signup", "token_hash": "not-a-token"},
        PROXY_SOURCE,
        anon_key,
        40,
        OTP_RATE,
        {"X-Boulio-Client-IP": "203.0.113.52"},
    )

    burst(
        "direct peer login",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        48,
        TOKEN_RATE,
        via="direct",
    )
    mostly_limited(
        "direct peer ignores a supplied client header",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        {
            "X-Boulio-Client-IP": "203.0.113.11",
            "X-Forwarded-For": "198.51.100.90",
            "CF-Connecting-IP": "198.51.100.91",
            "Sb-Forwarded-For": "198.51.100.92",
        },
        via="direct",
    )
    require_not_limited(
        "trusted proxy bucket stays independent of the direct peer",
        "POST",
        "/auth/v1/token?grant_type=password",
        invalid_login,
        PROXY_SOURCE,
        anon_key,
        {"X-Boulio-Client-IP": "203.0.113.11"},
    )
    print("PASS live rate limits")


def main() -> None:
    check_static()
    if "--static" in sys.argv[1:]:
        return
    if len(sys.argv) > 1:
        raise SystemExit(f"Usage: {Path(sys.argv[0]).name} [--static]")
    check_live()


if __name__ == "__main__":
    main()
