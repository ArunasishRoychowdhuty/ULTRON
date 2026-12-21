#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UNIT_SRC="$ROOT/Ultrons.Runtime/scripts/ultron-v2.service"
USER_SYSTEMD_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_DST="$USER_SYSTEMD_DIR/ultron-v2.service"
START_NOW=0
ENABLE_UNIT=1

while [ $# -gt 0 ]; do
  case "$1" in
    --start)
      START_NOW=1
      shift
      ;;
    --verify-only)
      ENABLE_UNIT=0
      shift
      ;;
    *)
      echo "Usage: $0 [--start] [--verify-only]" >&2
      exit 2
      ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  echo "[ERROR] Run this installer as the desktop user, not root; it installs a user service." >&2
  exit 1
fi

if [ ! -f "$UNIT_SRC" ]; then
  echo "[ERROR] Missing systemd unit template: $UNIT_SRC" >&2
  exit 1
fi

NODE_EXE="$(command -v node || true)"
if [ -z "$NODE_EXE" ]; then
  echo "[ERROR] Node.js not found in PATH." >&2
  exit 1
fi

mkdir -p "$USER_SYSTEMD_DIR"
sed \
  -e "s|/home/arun/ultron|$ROOT|g" \
  -e "s|^ExecStart=.*|ExecStart=$NODE_EXE $ROOT/Ultrons.Interface/control-center/server/server.mjs|" \
  "$UNIT_SRC" > "$UNIT_DST"

if ! command -v systemd-analyze >/dev/null 2>&1; then
  echo "[ERROR] systemd-analyze is required to verify the unit before installation." >&2
  exit 1
fi

if ! systemd-analyze --user verify "$UNIT_DST"; then
  echo "[ERROR] systemd rejected the ULTRON user service unit; refusing to enable it." >&2
  exit 1
fi

if [ "$ENABLE_UNIT" -eq 1 ] && command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable ultron-v2.service
  echo "[OK] Installed and enabled systemd user service: $UNIT_DST"
  if [ "$START_NOW" -eq 1 ]; then
    systemctl --user restart ultron-v2.service
    systemctl --user status --no-pager ultron-v2.service || true
  fi
else
  echo "[OK] Prepared systemd user service at $UNIT_DST"
fi
