#!/bin/sh
# Copy the reviewed backup programs into a root-owned directory.
# Run this as root after review. The timer does not execute the checkout.

set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run install-backup.sh as root." >&2
  exit 1
fi

SOURCE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
DEST=/usr/local/lib/boulio-backup

install -d -o root -g root -m 0755 "${DEST}"
install -o root -g root -m 0755 "${SOURCE}/backup.py" "${DEST}/backup.py"
install -o root -g root -m 0755 "${SOURCE}/backup-alert.sh" "${DEST}/backup-alert.sh"

# The deployment account must not be able to replace these programs.
if [ "$(stat -c %U "${DEST}/backup.py")" != "root" ]; then
  echo "Installed backup program is not owned by root." >&2
  exit 1
fi
find "${DEST}" -perm /022 -print | grep -q . && {
  echo "Installed backup directory is writable by the deployment account." >&2
  exit 1
}

echo "Installed reviewed backup programs in ${DEST}."
