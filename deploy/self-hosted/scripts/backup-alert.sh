#!/bin/sh
# Report a failed Boulio backup or backup check.
# The message has no database contents, tokens, or key material.

set -eu

when=$(date -u +%Y-%m-%dT%H:%M:%SZ)
logger -t boulio-backup -p user.err "Boulio backup failed at ${when}"

if [ -n "${BACKUP_ALERT_EMAIL:-}" ] && command -v mail >/dev/null 2>&1; then
  printf '%s\n' "Boulio backup failed at ${when}. Inspect the backup service. This message does not include secrets." \
    | mail -s "Boulio backup failed" "${BACKUP_ALERT_EMAIL}" \
    || logger -t boulio-backup -p user.err "Boulio backup alert mail failed at ${when}"
fi

exit 0
