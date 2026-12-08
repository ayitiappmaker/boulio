# shellcheck shell=sh
# Contabo grants Docker access through sudo only.
# Do not add the administrator to the docker group and do not change the
# Docker socket permissions. DEPLOY_ROOT must be set by the caller.

boulio_docker() {
  if [ "$(id -u)" -eq 0 ]; then
    docker "$@"
  else
    sudo docker "$@"
  fi
}

boulio_compose() {
  boulio_docker compose \
    --env-file "${DEPLOY_ROOT}/.env" \
    -f "${DEPLOY_ROOT}/docker-compose.yml" \
    "$@"
}

boulio_assert_no_published_ports() {
  service=$1
  container_id=$2
  bindings=$(boulio_docker inspect --format '{{json .HostConfig.PortBindings}}' "${container_id}")
  case "${bindings}" in
    ''|null|'{}')
      return 0
      ;;
  esac
  printf '%s unexpectedly publishes a host port: %s\n' "${service}" "${bindings}" >&2
  return 1
}
