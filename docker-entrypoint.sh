#!/bin/sh
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
TZ="${TZ:-Europe/Berlin}"

# Validate PUID and PGID as non-negative integers
case "$PUID" in
  ''|*[!0-9]*)
    echo "[archivium] Ungültige PUID: '$PUID' (erwartet wird eine positive Ganzzahl, z. B. 1000)." >&2
    exit 1
    ;;
esac

case "$PGID" in
  ''|*[!0-9]*)
    echo "[archivium] Ungültige PGID: '$PGID' (erwartet wird eine positive Ganzzahl, z. B. 1000)." >&2
    exit 1
    ;;
esac

export TZ

# Configure container timezone when running as root and zoneinfo exists
if [ "$(id -u)" -eq 0 ]; then
  case "$TZ" in
    ''|*..*|/*)
      echo "[archivium] Warnung: Ungültige Zeitzone TZ='$TZ', nutze Systemstandard." >&2
      ;;
    *)
      if [ -f "/usr/share/zoneinfo/$TZ" ]; then
        ln -snf "/usr/share/zoneinfo/$TZ" /etc/localtime 2>/dev/null || true
        printf '%s\n' "$TZ" > /etc/timezone 2>/dev/null || true
      else
        echo "[archivium] Warnung: Zeitzone '$TZ' in /usr/share/zoneinfo nicht gefunden." >&2
      fi
      ;;
  esac

  # Ensure persistent data directories exist
  mkdir -p /app/data/uploads /app/data/archives

  # Map built-in 'node' group and user to requested PGID/PUID
  CUR_GID="$(id -g node)"
  CUR_UID="$(id -u node)"

  if [ "$PGID" != "$CUR_GID" ]; then
    groupmod -o -g "$PGID" node
  fi

  if [ "$PUID" != "$CUR_UID" ] || [ "$PGID" != "$CUR_GID" ]; then
    usermod -o -u "$PUID" -g "$PGID" node
  fi

  # Fix ownership of /app/data if top-level or data subdirectories do not match PUID:PGID
  TARGET_OWNER="${PUID}:${PGID}"
  NEEDS_CHOWN=0
  for dir in /app/data /app/data/uploads /app/data/archives; do
    if [ "$(stat -c '%u:%g' "$dir" 2>/dev/null || echo '')" != "$TARGET_OWNER" ]; then
      NEEDS_CHOWN=1
      break
    fi
  done

  if [ "$NEEDS_CHOWN" -eq 1 ]; then
    chown -R "$TARGET_OWNER" /app/data
  fi

  if [ -d /home/node ] && [ "$(stat -c '%u:%g' /home/node 2>/dev/null || echo '')" != "$TARGET_OWNER" ]; then
    chown -R "$TARGET_OWNER" /home/node
  fi

  export HOME=/home/node

  # Drop root privileges and exec main application under PUID:PGID
  exec su-exec "${PUID}:${PGID}" "$@"
fi

# Container was started explicitly as a non-root user (e.g. docker run --user)
mkdir -p /app/data/uploads /app/data/archives 2>/dev/null || true
exec "$@"
