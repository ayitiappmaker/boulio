#!/bin/sh
set -eu

if [ -z "${ANON_KEY:-}" ] || [ -z "${SERVICE_ROLE_KEY:-}" ]; then
  echo "ANON_KEY and SERVICE_ROLE_KEY are required" >&2
  exit 1
fi

# JWTs use base64url and cannot contain the sed delimiter used here.
# Docker's host proxy connects from the compose-network gateway. Envoy trusts
# X-Boulio-Client-IP only from that address, 127.0.0.1, and ::1.
proxy_hex=$(awk '$2 == "00000000" { print $3; exit }' /proc/net/route)
case "${proxy_hex}" in
  ''|00000000)
    echo "Could not determine the compose network gateway" >&2
    exit 1
    ;;
esac
proxy_peer=$(
  printf '%d.%d.%d.%d' \
    "0x$(printf '%s' "${proxy_hex}" | cut -c7-8)" \
    "0x$(printf '%s' "${proxy_hex}" | cut -c5-6)" \
    "0x$(printf '%s' "${proxy_hex}" | cut -c3-4)" \
    "0x$(printf '%s' "${proxy_hex}" | cut -c1-2)"
)
case "${proxy_peer}" in
  ''|*[!0-9.]*)
    echo "Invalid compose network gateway" >&2
    exit 1
    ;;
esac
sed \
  -e "s|\${ANON_KEY}|${ANON_KEY}|g" \
  -e "s|\${SERVICE_ROLE_KEY}|${SERVICE_ROLE_KEY}|g" \
  -e "s|\${BOULIO_PROXY_PEER}|${proxy_peer}|g" \
  /etc/envoy/envoy.template.yaml > /tmp/envoy.yaml

exec envoy -c /tmp/envoy.yaml
