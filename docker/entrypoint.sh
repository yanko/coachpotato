#!/bin/sh
# Container entrypoint (runs inside the Linux image only).
# As root: apply UMASK, make /config owned by PUID:PGID, then drop to that user and exec the
# command (Node becomes PID 1 and gets SIGTERM directly). Started with --user: just exec.
# Migrations run when the server opens the database, after a pre_migrate backup if any are pending.
set -eu

umask "${UMASK:-022}"

# A second backup copy (another share): map a host folder to /backup-copy and it's used without
# setting BACKUP_COPY_DIR as well. Never chowned; only checked.
if [ -z "${BACKUP_COPY_DIR:-}" ] && awk '$5 == "/backup-copy" { found = 1 } END { exit !found }' /proc/self/mountinfo; then
  export BACKUP_COPY_DIR=/backup-copy
fi

if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi

PUID="${PUID:-99}"
PGID="${PGID:-100}"
case "${PUID}:${PGID}" in
  *[!0-9:]* | :* | *:) echo "coachpotato: PUID and PGID must be numbers (got ${PUID}:${PGID})" >&2; exit 64 ;;
esac
if [ "$PUID" = "0" ]; then
  echo "coachpotato: refusing to run as root (PUID=0); use Unraid's default 99 (nobody) or your own user id" >&2
  exit 64
fi

CONFIG_DIR="${CONFIG_DIR:-/config}"
mkdir -p "$CONFIG_DIR"
# Only touch what isn't owned yet, so restarts stay fast on a large /config.
find "$CONFIG_DIR" \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown -h "$PUID:$PGID" {} +

# The inbox is usually a user share: never chown it, only warn if the app can't use it.
if [ -n "${INBOX_DIR:-}" ]; then
  if [ ! -d "$INBOX_DIR" ]; then
    mkdir -p "$INBOX_DIR" && chown "$PUID:$PGID" "$INBOX_DIR"
  elif ! setpriv --reuid="$PUID" --regid="$PGID" --clear-groups test -w "$INBOX_DIR"; then
    echo "coachpotato: warning: $INBOX_DIR isn't writable by ${PUID}:${PGID}; files dropped there can't be moved after import" >&2
  fi
fi

if [ -n "${BACKUP_COPY_DIR:-}" ] && [ -d "$BACKUP_COPY_DIR" ] \
  && ! setpriv --reuid="$PUID" --regid="$PGID" --clear-groups test -w "$BACKUP_COPY_DIR"; then
  echo "coachpotato: warning: $BACKUP_COPY_DIR isn't writable by ${PUID}:${PGID}; backups will fail until it is" >&2
fi

export HOME="$CONFIG_DIR"
exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups --inh-caps=-all -- "$@"
