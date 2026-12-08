#!/bin/sh
set -eu

DEPLOY_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
COMPOSE="docker compose --env-file ${DEPLOY_ROOT}/.env -f ${DEPLOY_ROOT}/docker-compose.yml"

POSTGRES_DB=$("${DEPLOY_ROOT}/scripts/read-env.py" POSTGRES_DB)
GATEWAY_PORT=$("${DEPLOY_ROOT}/scripts/read-env.py" GATEWAY_PORT)
ANON_KEY=$("${DEPLOY_ROOT}/scripts/read-env.py" ANON_KEY)

for service in db auth rest functions gateway; do
  container_id=$(${COMPOSE} ps -q "${service}")
  if [ -z "${container_id}" ]; then
    echo "Missing container for ${service}" >&2
    exit 1
  fi
  health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${container_id}")
  if [ "${health}" != "healthy" ]; then
    echo "${service} is not healthy: ${health}" >&2
    exit 1
  fi
done

published=$(${COMPOSE} port gateway 8000)
case "${published}" in
  127.0.0.1:"${GATEWAY_PORT}") ;;
  *)
    echo "Gateway is not bound exclusively to IPv4 loopback: ${published}" >&2
    exit 1
    ;;
esac

for service in db auth rest functions; do
  if [ -n "$(${COMPOSE} port "${service}" 2>/dev/null)" ]; then
    echo "${service} unexpectedly publishes a host port" >&2
    exit 1
  fi
done

BASE_URL="http://127.0.0.1:${GATEWAY_PORT}"
curl --silent --show-error --fail "${BASE_URL}/healthz" >/dev/null
curl --silent --show-error --fail \
  --header "apikey: ${ANON_KEY}" \
  "${BASE_URL}/auth/v1/health" >/dev/null

rpc_payload=$(curl --silent --show-error --fail \
  --request POST \
  --header "apikey: ${ANON_KEY}" \
  --header "Authorization: Bearer ${ANON_KEY}" \
  --header "Content-Type: application/json" \
  --data '{"p_request_code":"invalid"}' \
  "${BASE_URL}/rest/v1/rpc/get_public_data_request")
if [ "${rpc_payload}" != "[]" ]; then
  echo "Privacy RPC returned data for an invalid code" >&2
  exit 1
fi

function_status=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
  --request OPTIONS \
  "${BASE_URL}/functions/v1/create-payment")
if [ "${function_status}" != "200" ]; then
  echo "Edge Function route failed its non-transactional CORS probe: HTTP ${function_status}" >&2
  exit 1
fi

privacy_check=$(${COMPOSE} exec -T db psql \
  --username postgres \
  --dbname "${POSTGRES_DB}" \
  --no-password \
  --tuples-only \
  --no-align \
  --set ON_ERROR_STOP=1 \
  --command "select (to_regprocedure('public.get_public_data_request(text)') is not null and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'data_requests' and policyname = 'Data requests are publicly readable when open'))::text")
if [ "${privacy_check}" != "true" ]; then
  echo "Merged data-request privacy migration is not active" >&2
  exit 1
fi

echo "Five-service routing and privacy verification: PASS"
