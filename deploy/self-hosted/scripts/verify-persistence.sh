#!/bin/sh
set -eu

DEPLOY_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
# shellcheck source-path=SCRIPTDIR
# shellcheck source=docker.sh
. "${DEPLOY_ROOT}/scripts/docker.sh"

POSTGRES_DB=$("${DEPLOY_ROOT}/scripts/read-env.py" POSTGRES_DB)

marker=$(python3 -c 'import secrets; print(secrets.token_hex(16))')

db_psql() {
  boulio_compose exec -T db psql \
    --username postgres \
    --dbname "${POSTGRES_DB}" \
    --no-password \
    --tuples-only \
    --no-align \
    --set ON_ERROR_STOP=1 \
    "$@"
}

db_psql --command "
  create table if not exists boulio_deploy.persistence_probe (
    marker text primary key,
    created_at timestamptz not null default now()
  );
  insert into boulio_deploy.persistence_probe (marker) values ('${marker}');
" >/dev/null

boulio_compose restart db
boulio_compose up -d --wait db

persisted=$(db_psql --command \
  "select count(*) from boulio_deploy.persistence_probe where marker = '${marker}'")
if [ "${persisted}" != "1" ]; then
  echo "PostgreSQL persistence probe failed" >&2
  exit 1
fi

db_psql --command \
  "delete from boulio_deploy.persistence_probe where marker = '${marker}'" >/dev/null

boulio_compose up -d --wait auth rest functions gateway
echo "PostgreSQL restart persistence verification: PASS"
