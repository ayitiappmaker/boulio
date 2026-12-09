#!/bin/sh
# Prove backup and restore on a throwaway database.
# Refuses to start when the production database container already exists.
# Do not run this on the Contabo host.

set -eu

DEPLOY_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "${DEPLOY_ROOT}"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=docker.sh
. "${DEPLOY_ROOT}/scripts/docker.sh"

if boulio_docker inspect boulio-supabase-db >/dev/null 2>&1; then
  echo "Refusing to drill while boulio-supabase-db exists." >&2
  exit 1
fi
if [ -e "${DEPLOY_ROOT}/.env" ]; then
  echo "Refusing to drill while deploy/self-hosted/.env exists." >&2
  exit 1
fi

WORK=$(mktemp -d)
export WORK
chmod 700 "${WORK}"
RESTORE_VOLUME=boulio-backup-restore-drill
RESTORE_CONTAINER=boulio-backup-restore-db
RESTORE_NETWORK=boulio-backup-restore

cleanup() {
  status=$?
  boulio_docker rm -f "${RESTORE_CONTAINER}" >/dev/null 2>&1 || true
  boulio_docker volume rm "${RESTORE_VOLUME}" >/dev/null 2>&1 || true
  boulio_docker network rm "${RESTORE_NETWORK}" >/dev/null 2>&1 || true
  if [ -f "${DEPLOY_ROOT}/.env" ]; then
    boulio_compose down --volumes --remove-orphans >/dev/null 2>&1 || true
    rm -f "${DEPLOY_ROOT}/.env"
  fi
  rm -rf "${WORK}"
  exit "${status}"
}
trap cleanup EXIT

python3 - <<'PY'
import secrets
from pathlib import Path
import os
key = Path(os.environ["WORK"]) / "key"
key.write_text(secrets.token_urlsafe(48) + "\n", encoding="utf-8")
key.chmod(0o600)
PY

export BACKUP_DIR="${WORK}/backups"
export BACKUP_KEY_FILE="${WORK}/key"
export BACKUP_OFFSITE_DEST="${WORK}/boulio-backups"
mkdir -p "${BACKUP_DIR}" "${BACKUP_OFFSITE_DEST}"
chmod 700 "${BACKUP_DIR}" "${BACKUP_OFFSITE_DEST}"

"${DEPLOY_ROOT}/scripts/backup.py" self-test
"${DEPLOY_ROOT}/scripts/generate-env.py"
python3 - <<'PY'
from pathlib import Path
path = Path(".env")
replacements = {
    "SUPABASE_PUBLIC_URL": "http://127.0.0.1:8000",
    "API_EXTERNAL_URL": "http://127.0.0.1:8000/auth/v1",
    "SITE_URL": "http://127.0.0.1:8000",
    "ADDITIONAL_REDIRECT_URLS": "http://127.0.0.1:8000/auth/callback",
    "EXPO_PUBLIC_SUPABASE_URL": "http://127.0.0.1:8000",
    "SMTP_HOST": "127.0.0.1",
    "SMTP_PORT": "2525",
    "SMTP_ADMIN_EMAIL": "auth@example.com",
    "SMTP_USER": "auth@example.com",
    "SMTP_PASS": "unused-isolated-smtp-secret",
    "SMTP_SENDER_NAME": "Boulio",
    "ENABLE_EMAIL_AUTOCONFIRM": "true",
    "CHECKOUT_SUCCESS_URL": "http://127.0.0.1:8000/checkout-success",
    "CHECKOUT_CANCEL_URL": "http://127.0.0.1:8000/topup",
    "FULFILLMENT_ADMIN_EMAILS": "admin@example.com",
    "POSTGRES_DATA_VOLUME": "boulio-backup-drill-data",
    "POSTGRES_CONFIG_VOLUME": "boulio-backup-drill-config",
}
lines = path.read_text(encoding="utf-8").splitlines()
seen = set()
for index, line in enumerate(lines):
    name, separator, _value = line.partition("=")
    if separator and name in replacements:
        lines[index] = f"{name}={replacements[name]}"
        seen.add(name)
missing = sorted(set(replacements) - seen)
if missing:
    raise SystemExit("missing keys: " + ", ".join(missing))
path.write_text("\n".join(lines) + "\n", encoding="utf-8")
path.chmod(0o600)
PY
"${DEPLOY_ROOT}/scripts/validate-env.py" --allow-localhost

boulio_compose up -d --wait db auth
"${DEPLOY_ROOT}/scripts/apply-migrations.sh" >/dev/null
"${DEPLOY_ROOT}/scripts/backup.py" seed-marker --container boulio-supabase-db >/dev/null
"${DEPLOY_ROOT}/scripts/backup.py" probe-signup >/dev/null
"${DEPLOY_ROOT}/scripts/backup.py" inventory --container boulio-supabase-db --output "${WORK}/before.json" >/dev/null

"${DEPLOY_ROOT}/scripts/backup.py" backup > "${WORK}/backup.json"
"${DEPLOY_ROOT}/scripts/backup.py" check --deep --require-offsite --max-age-hours 1 > "${WORK}/check.json"
"${DEPLOY_ROOT}/scripts/backup.py" verify-secrets >/dev/null

python3 - <<'PY'
import os
from pathlib import Path
values = {}
for line in Path(".env").read_text(encoding="utf-8").splitlines():
    name, separator, value = line.partition("=")
    if separator and name in {"POSTGRES_PASSWORD", "POSTGRES_DB"}:
        values[name] = value
if "POSTGRES_PASSWORD" not in values or len(values["POSTGRES_PASSWORD"]) < 32:
    raise SystemExit("restore environment is missing the database password")
path = Path(os.environ["WORK"]) / "restore.env"
path.write_text(
    f"POSTGRES_PASSWORD={values['POSTGRES_PASSWORD']}\nPOSTGRES_DB={values.get('POSTGRES_DB', 'postgres')}\n",
    encoding="utf-8",
)
path.chmod(0o600)
PY

IMAGE=$(awk '/supabase\/postgres:.*@sha256:/ { print $2; exit }' "${DEPLOY_ROOT}/docker-compose.yml")
boulio_docker network create "${RESTORE_NETWORK}" >/dev/null
boulio_docker volume create "${RESTORE_VOLUME}" >/dev/null
boulio_docker run -d \
  --name "${RESTORE_CONTAINER}" \
  --network "${RESTORE_NETWORK}" \
  --env-file "${WORK}/restore.env" \
  --shm-size=256m \
  -v "${RESTORE_VOLUME}:/var/lib/postgresql/data" \
  "${IMAGE}" >/dev/null

ready=0
i=0
while [ "${i}" -lt 40 ]; do
  if boulio_docker exec -u postgres "${RESTORE_CONTAINER}" pg_isready --username=postgres >/dev/null 2>&1; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 3
done
if [ "${ready}" -ne 1 ]; then
  echo "Isolated restore database did not become ready." >&2
  exit 1
fi

"${DEPLOY_ROOT}/scripts/backup.py" restore \
  --target-container "${RESTORE_CONTAINER}" \
  --confirm-isolated > "${WORK}/restore.json"
"${DEPLOY_ROOT}/scripts/backup.py" inventory \
  --container "${RESTORE_CONTAINER}" \
  --output "${WORK}/after.json" >/dev/null
"${DEPLOY_ROOT}/scripts/backup.py" compare \
  --left "${WORK}/before.json" \
  --right "${WORK}/after.json" > "${WORK}/compare.json"

python3 - <<'PY'
import json
import os
from pathlib import Path
work = Path(os.environ["WORK"])
backup = json.loads((work / "backup.json").read_text(encoding="utf-8"))
restore = json.loads((work / "restore.json").read_text(encoding="utf-8"))
compared = json.loads((work / "compare.json").read_text(encoding="utf-8"))
before = json.loads((work / "before.json").read_text(encoding="utf-8"))
ciphertext = int(backup["ciphertext_bytes"])
copies = 11
gib = (ciphertext * copies) / 1_000_000_000
print(json.dumps({
    "backup_seconds": backup["backup_seconds"],
    "restore_seconds": restore["restore_seconds"],
    "ciphertext_bytes": ciphertext,
    "database_plaintext_bytes": backup["database_plaintext_bytes"],
    "globals_plaintext_bytes": backup["globals_plaintext_bytes"],
    "secrets_bytes": backup["secrets_bytes"],
    "toc_entries": backup["toc_entries"],
    "offsite": backup["offsite"],
    "auth_users": compared["auth_users"],
    "tables": compared["tables"],
    "marker_rows": compared["marker_rows"],
    "schemas": compared["schemas"],
    "roles": compared["roles"],
    "wal": before["wal"],
    "retention_copies": copies,
    "retained_decimal_gb": round(gib, 6),
    "r2_monthly_usd_within_free_tier": 0 if gib <= 10 else None,
}, sort_keys=True))
PY
