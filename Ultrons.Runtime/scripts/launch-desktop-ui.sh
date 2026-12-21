#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PY_BIN="$ROOT/.venv/bin/python"
PORT="${ULTRON_PORT:-8765}"
MODE="minimal"

while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      PORT="${2:-8765}"
      shift 2
      ;;
    --minimal)
      MODE="minimal"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

if [ ! -x "$PY_BIN" ]; then
  echo "[ERROR] Python venv not found at $PY_BIN" >&2
  exit 1
fi

if [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  echo "[ERROR] No graphical display (DISPLAY/WAYLAND_DISPLAY) detected." >&2
  exit 1
fi

export ULTRON_URL="http://127.0.0.1:$PORT"
SCRIPT="$ROOT/Ultrons.Interface/desktop-ui/ultron_minimal.py"

mkdir -p "$ROOT/Ultrons.Runtime/logs"
nohup "$PY_BIN" "$SCRIPT" >"$ROOT/Ultrons.Runtime/logs/desktop-ui.out.log" 2>"$ROOT/Ultrons.Runtime/logs/desktop-ui.err.log" </dev/null &
echo "ULTRON Desktop UI launched (PID=$!, mode=$MODE)."
