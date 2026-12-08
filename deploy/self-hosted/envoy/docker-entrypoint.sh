#!/bin/sh
set -eu

if [ -z "${ANON_KEY:-}" ] || [ -z "${SERVICE_ROLE_KEY:-}" ]; then
  echo "ANON_KEY and SERVICE_ROLE_KEY are required" >&2
  exit 1
fi

# JWTs use base64url and cannot contain the sed delimiter used here.
sed \
  -e "s|\${ANON_KEY}|${ANON_KEY}|g" \
  -e "s|\${SERVICE_ROLE_KEY}|${SERVICE_ROLE_KEY}|g" \
  /etc/envoy/envoy.template.yaml > /tmp/envoy.yaml

exec envoy -c /tmp/envoy.yaml
