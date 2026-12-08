#!/bin/sh
set -eu

DEPLOY_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
COMPOSE="docker compose --env-file ${DEPLOY_ROOT}/.env -f ${DEPLOY_ROOT}/docker-compose.yml"

if [ "${1:-}" = "--allow-localhost" ]; then
  "${DEPLOY_ROOT}/scripts/validate-env.py" --allow-localhost
elif [ "$#" -gt 0 ]; then
  echo "Usage: $0 [--allow-localhost]" >&2
  exit 2
else
  "${DEPLOY_ROOT}/scripts/validate-env.py"
fi

# Auth must initialize auth.users before Boulio's migrations reference it.
${COMPOSE} up -d --wait db auth
"${DEPLOY_ROOT}/scripts/apply-migrations.sh"

# Start only the approved five-service stack.
${COMPOSE} up -d --wait rest functions gateway

"${DEPLOY_ROOT}/scripts/verify.sh"
