#!/bin/sh
set -eu

DEPLOY_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
REPOSITORY_ROOT=$(CDPATH='' cd -- "${DEPLOY_ROOT}/../.." && pwd)
# shellcheck source-path=SCRIPTDIR
# shellcheck source=docker.sh
. "${DEPLOY_ROOT}/scripts/docker.sh"
MIGRATIONS_DIR="${REPOSITORY_ROOT}/supabase/migrations"
PRIVACY_MIGRATION="${MIGRATIONS_DIR}/20261207_000012_restrict_public_data_request_lookup.sql"

if [ ! -f "${PRIVACY_MIGRATION}" ]; then
  echo "Required merged privacy migration is missing: ${PRIVACY_MIGRATION}" >&2
  exit 1
fi

POSTGRES_DB=$("${DEPLOY_ROOT}/scripts/read-env.py" POSTGRES_DB)

db_psql() {
  # Password remains inside the db container environment and never appears in argv.
  boulio_compose exec -T db psql \
    --username postgres \
    --dbname "${POSTGRES_DB}" \
    --no-password \
    --set ON_ERROR_STOP=1 \
    "$@"
}

db_psql <<'SQL'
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
  applied_digest=$(db_psql --tuples-only --no-align --command \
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
  migration_sql=$(python3 - "${migration}" <<'PYSQL'
import sys
from pathlib import Path

lines = Path(sys.argv[1]).read_text().splitlines()
nonempty = [i for i, line in enumerate(lines) if line.strip()]

if nonempty:
    first, last = nonempty[0], nonempty[-1]
    if (lines[first].strip().upper() == "BEGIN;"
            and lines[last].strip().upper() == "COMMIT;"):
        del lines[last]
        del lines[first]

print("\n".join(lines))
PYSQL
  )

  {
    printf '%s\\n' "${migration_sql}"
    printf "\ninsert into boulio_deploy.schema_migrations (filename, sha256) values ('%s', '%s');\n" \
      "${filename}" "${digest}"
  } | db_psql --single-transaction --file=-
done

echo "Boulio migrations: PASS"
