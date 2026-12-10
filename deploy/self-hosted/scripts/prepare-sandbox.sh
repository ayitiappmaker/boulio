#!/bin/sh
# Prepare the isolated guest-transaction sandbox.
# Creates the boulio_sandbox database, applies migrations through the current
# set, maps only the verified Natcom Airtime $5 product, and starts the
# loopback stack. Does not create a payment, call Stripe, or call DT One.
set -eu

DEPLOY_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
REPOSITORY_ROOT=$(CDPATH='' cd -- "${DEPLOY_ROOT}/../.." && pwd)
MIGRATIONS_DIR="${REPOSITORY_ROOT}/supabase/migrations"
SANDBOX_SQL="${REPOSITORY_ROOT}/supabase/sql/sandbox"
ENV_FILE="${DEPLOY_ROOT}/.env.sandbox"

cd "${DEPLOY_ROOT}"

if [ ! -f "${ENV_FILE}" ]; then
  echo "Missing .env.sandbox. Run ./scripts/generate-env.py --sandbox first." >&2
  exit 1
fi

./scripts/validate-env.py --sandbox

boulio_docker() {
  if [ "$(id -u)" -eq 0 ]; then
    docker "$@"
  else
    sudo docker "$@"
  fi
}

compose() {
  boulio_docker compose \
    -p boulio-sandbox \
    --env-file "${ENV_FILE}" \
    -f "${DEPLOY_ROOT}/docker-compose.yml" \
    -f "${DEPLOY_ROOT}/docker-compose.sandbox.yml" \
    "$@"
}

sandbox_psql() {
  dbname=$1
  shift
  compose exec -T db psql \
    --username postgres \
    --dbname "${dbname}" \
    --no-password \
    --set ON_ERROR_STOP=1 \
    "$@"
}

# The pinned image keeps postgres able to create databases, but not a superuser.
# Template creation has to disconnect the image's supabase_admin sessions.
admin_psql() {
  dbname=$1
  shift
  compose exec -T db psql \
    --username supabase_admin \
    --dbname "${dbname}" \
    --no-password \
    --set ON_ERROR_STOP=1 \
    "$@"
}

echo "Starting the sandbox database only."
compose up -d db

ready=0
attempt=0
while [ "${attempt}" -lt 60 ]; do
  if sandbox_psql postgres --command 'select 1' >/dev/null 2>&1; then
    ready=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done
if [ "${ready}" -ne 1 ]; then
  echo "Sandbox database did not become ready." >&2
  exit 1
fi

exists=$(sandbox_psql postgres --tuples-only --no-align --command "select 1 from pg_database where datname = 'boulio_sandbox'")
if [ "${exists}" != "1" ]; then
  echo "Creating the boulio_sandbox database from the initialized postgres database."
  created=0
  attempt=0
  while [ "${attempt}" -lt 10 ]; do
    admin_psql postgres --command "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'postgres' and pid <> pg_backend_pid();" >/dev/null || true
    if admin_psql postgres --command "create database boulio_sandbox template postgres;" >/dev/null 2>&1; then
      created=1
      break
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  if [ "${created}" -ne 1 ]; then
    echo "Could not create the boulio_sandbox database." >&2
    exit 1
  fi
fi

jwt_exp=$(python3 -c '
from pathlib import Path
for line in Path(".env.sandbox").read_text(encoding="utf-8").splitlines():
    if line.startswith("JWT_EXPIRY="):
        print(line.split("=", 1)[1])
        break
')
case "${jwt_exp}" in
  ''|*[!0-9]*)
    echo "JWT_EXPIRY must be a number." >&2
    exit 1
    ;;
esac
# public is owned by pg_database_owner. Production works because postgres owns
# that database. Match that ownership so the same migrations can create objects.
admin_psql postgres --command "alter database boulio_sandbox owner to postgres;" >/dev/null
admin_psql postgres --command "alter database boulio_sandbox set \"app.settings.jwt_exp\" to '${jwt_exp}';" >/dev/null

sandbox_psql boulio_sandbox <<'SQL'
create schema if not exists boulio_deploy;
create table if not exists boulio_deploy.schema_migrations (
  filename text primary key,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now()
);
revoke all on schema boulio_deploy from public, anon, authenticated;
revoke all on table boulio_deploy.schema_migrations from public, anon, authenticated;
SQL

for migration in "${MIGRATIONS_DIR}"/*.sql; do
  filename=$(basename "${migration}")
  case "${filename}" in
    *[!A-Za-z0-9_.-]*)
      echo "Unsafe migration filename: ${filename}" >&2
      exit 1
      ;;
  esac
  digest=$(sha256sum "${migration}" | awk '{print $1}')
  applied_digest=$(sandbox_psql boulio_sandbox --tuples-only --no-align --command \
    "select sha256 from boulio_deploy.schema_migrations where filename = '${filename}'")
  if [ -n "${applied_digest}" ]; then
    if [ "${applied_digest}" != "${digest}" ]; then
      echo "Applied migration changed on disk: ${filename}" >&2
      exit 1
    fi
    echo "Already applied: ${filename}"
    continue
  fi
  echo "Applying: ${filename}"
  {
    cat "${migration}"
    printf "\ninsert into boulio_deploy.schema_migrations (filename, sha256) values ('%s', '%s');\n" \
      "${filename}" "${digest}"
  } | sandbox_psql boulio_sandbox --single-transaction
done

echo "Applying the verified Natcom sandbox mapping."
sandbox_psql boulio_sandbox < "${SANDBOX_SQL}/natcom-airtime-5-apply.sql" >/dev/null
sandbox_psql boulio_sandbox < "${SANDBOX_SQL}/natcom-airtime-5-only-active.sql" >/dev/null

catalog=$(sandbox_psql boulio_sandbox --tuples-only --no-align --command \
  "select current_database() || '|' || count(*)::text || '|' || min(name) || '|' || (min(total_usd) = 5.99)::text || '|' || min(external_product_id) || '|' || min(external_product_metadata->>'recipient_receives') from public.topup_products where active")
if [ "${catalog}" != "boulio_sandbox|1|Natcom Airtime \$5|true|9762|647.21 HTG" ]; then
  echo "Sandbox catalog check failed." >&2
  exit 1
fi
echo "Sandbox catalog: one active Natcom Airtime \$5 product in boulio_sandbox."

limit_migration=$(sandbox_psql boulio_sandbox --tuples-only --no-align --command \
  "select count(*) from boulio_deploy.schema_migrations where filename = '20261209_000017_boulio_unpaid_order_limit.sql'")
if [ "${limit_migration}" != "1" ]; then
  echo "Migration 000017 is not applied to boulio_sandbox." >&2
  exit 1
fi

echo "Starting the sandbox auth, API, functions, and loopback gateway."
compose up -d

python3 - <<'PY'
import json
from pathlib import Path
import time
import urllib.error
import urllib.request

values = {}
for line in Path(".env.sandbox").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    name, value = line.split("=", 1)
    values[name] = value

base = values["SUPABASE_PUBLIC_URL"].rstrip("/")
anon = values["ANON_KEY"]
headers = {"apikey": anon, "Authorization": f"Bearer {anon}", "Content-Type": "application/json"}

deadline = time.time() + 120
healthy = False
while time.time() < deadline:
    try:
        with urllib.request.urlopen(base + "/healthz", timeout=3) as response:
            healthy = response.status == 200
            if healthy:
                break
    except Exception:
        time.sleep(2)
if not healthy:
    raise SystemExit("Sandbox gateway did not become healthy.")

request = urllib.request.Request(base + "/auth/v1/signup", data=b"{}", headers=headers, method="POST")
with urllib.request.urlopen(request, timeout=20) as response:
    payload = json.load(response)
user = payload.get("user") or {}
if not user.get("is_anonymous"):
    raise SystemExit("Anonymous sign-in did not return an anonymous user.")

product_request = urllib.request.Request(
    base + "/rest/v1/topup_products?select=name,total_usd,external_product_id&active=eq.true",
    headers=headers,
    method="GET",
)
with urllib.request.urlopen(product_request, timeout=20) as response:
    products = json.load(response)
if len(products) != 1 or products[0].get("external_product_id") != "9762":
    raise SystemExit("Sandbox catalog is not limited to the verified Natcom product.")

webhook = urllib.request.Request(
    base + "/functions/v1/stripe-webhook",
    data=b"{}",
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(webhook, timeout=20) as response:
        webhook_status = response.status
        webhook_body = json.load(response)
except urllib.error.HTTPError as error:
    webhook_status = error.code
    webhook_body = json.loads(error.read().decode("utf-8"))
webhook_code = webhook_body.get("code")
if webhook_code not in {"WEBHOOK_NOT_CONFIGURED", "MISSING_STRIPE_SIGNATURE", "INVALID_STRIPE_SIGNATURE"}:
    raise SystemExit("Stripe webhook route is not ready.")

print("Sandbox gateway: loopback healthy")
print("Anonymous authentication: functional")
print("Active catalog product: Natcom Airtime $5 / 9762")
print(f"Stripe webhook route: {webhook_status} {webhook_code}")
print("No payment or supplier transaction was started.")
PY
