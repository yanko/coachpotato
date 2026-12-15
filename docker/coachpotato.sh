#!/bin/sh
# `coachpotato <command>` inside the container (SPEC OPS-5), e.g.
#   docker exec coachpotato coachpotato backup
# `docker exec` runs as root: drop to PUID:PGID first so files in /config keep the app's owner.
set -eu
umask "${UMASK:-022}"
if [ -z "${BACKUP_COPY_DIR:-}" ] && awk '$5 == "/backup-copy" { found = 1 } END { exit !found }' /proc/self/mountinfo; then
  export BACKUP_COPY_DIR=/backup-copy
fi
if [ "$(id -u)" = "0" ]; then
  exec setpriv --reuid="${PUID:-99}" --regid="${PGID:-100}" --clear-groups --inh-caps=-all -- \
    node /app/apps/api/src/cli.ts "$@"
fi
exec node /app/apps/api/src/cli.ts "$@"
