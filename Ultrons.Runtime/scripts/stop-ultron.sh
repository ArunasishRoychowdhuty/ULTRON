#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$PATH"

LOGS="$ROOT/Ultrons.Runtime/logs"
PID_FILE="$LOGS/ultron.pid"
STOP_SENTINEL="$LOGS/ultron.stopped"
mkdir -p "$LOGS"

date -Is > "$STOP_SENTINEL"

is_ultron_pid() {
  local pid="$1"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || return 1
  local cmdline
  cmdline="$(ps -p "$pid" -o args= 2>/dev/null || true)"
  case "$cmdline" in
    *"Ultrons.Interface/control-center/server/server.mjs"*) return 0 ;;
    *) return 1 ;;
  esac
}

TARGET_PIDS=()
if [ -f "$PID_FILE" ]; then
  raw_pid="$(tr -dc '0-9' < "$PID_FILE" || true)"
  if [ -n "$raw_pid" ] && is_ultron_pid "$raw_pid"; then
    TARGET_PIDS+=("$raw_pid")
  fi
fi

while IFS= read -r pid; do
  [ -n "$pid" ] || continue
  if is_ultron_pid "$pid"; then
    already=0
    for existing in "${TARGET_PIDS[@]:-}"; do
      [ "$existing" = "$pid" ] && already=1 && break
    done
    [ "$already" -eq 0 ] && TARGET_PIDS+=("$pid")
  fi
done < <(pgrep -f "Ultrons.Interface/control-center/server/server.mjs" || true)

if [ "${#TARGET_PIDS[@]}" -eq 0 ]; then
  rm -f "$PID_FILE"
  echo "ULTRON Control Center is already stopped."
  exit 0
fi

for pid in "${TARGET_PIDS[@]}"; do
  kill -TERM "$pid" 2>/dev/null || true
  stopped=0
  for _ in $(seq 1 30); do
    if ! kill -0 "$pid" 2>/dev/null; then
      stopped=1
      break
    fi
    sleep 0.5
  done
  if [ "$stopped" -ne 1 ]; then
    echo "[ERROR] ULTRON PID $pid did not exit within 15 seconds." >&2
    exit 1
  fi
done

rm -f "$PID_FILE"
echo "ULTRON Control Center stopped and verified."
