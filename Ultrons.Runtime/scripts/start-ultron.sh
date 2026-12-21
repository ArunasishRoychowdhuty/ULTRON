#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$PATH"

PORT="${ULTRON_PORT:-8765}"
NO_BROWSER=0
WITH_BROWSER=0
WITH_DESKTOP_UI=0

while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      PORT="${2:-8765}"
      shift 2
      ;;
    --no-ui|--no-browser)
      NO_BROWSER=1
      shift
      ;;
    --browser)
      WITH_BROWSER=1
      shift
      ;;
    --desktop-ui)
      WITH_DESKTOP_UI=1
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "[ERROR] Node.js 22+ not found in PATH." >&2
  exit 1
fi

LOGS="$ROOT/Ultrons.Runtime/logs"
mkdir -p "$LOGS"
rm -f "$LOGS/ultron.stopped"

for logname in ultron.out.log ultron.err.log; do
  lp="$LOGS/$logname"
  if [ -f "$lp" ] && [ "$(wc -c < "$lp")" -gt 5242880 ]; then
    mv -f "$lp" "$lp.1"
  fi
done

health_ok() {
  node -e "fetch('http://127.0.0.1:' + process.argv[1] + '/api/health', { signal: AbortSignal.timeout(2000) }).then(r => r.json()).then(d => process.exit(d && d.ok ? 0 : 1)).catch(() => process.exit(1))" "$PORT"
}

if health_ok; then
  echo "ULTRON is already running at http://127.0.0.1:$PORT"
else
  if command -v ss >/dev/null 2>&1 && ss -ltn "sport = :$PORT" | grep -q ":$PORT"; then
    echo "[ERROR] Port $PORT is already bound by another process; refusing duplicate server launch." >&2
    exit 1
  fi

  export ULTRON_PORT="$PORT"
  export OLLAMA_MAX_LOADED_MODELS="${OLLAMA_MAX_LOADED_MODELS:-1}"
  export OLLAMA_NUM_PARALLEL="${OLLAMA_NUM_PARALLEL:-1}"

  cd "$ROOT"
  nohup "$NODE_BIN" "$ROOT/Ultrons.Interface/control-center/server/server.mjs" \
    >"$LOGS/ultron.out.log" 2>"$LOGS/ultron.err.log" </dev/null &
  SERVER_PID=$!
  echo "$SERVER_PID" > "$LOGS/ultron.pid"

  READY=0
  for _ in $(seq 1 25); do
    if health_ok; then
      READY=1
      break
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done

  if [ "$READY" -ne 1 ]; then
    echo "[ERROR] ULTRON did not become healthy on port $PORT. Check $LOGS/ultron.err.log" >&2
    tail -n 20 "$LOGS/ultron.err.log" >&2 || true
    exit 1
  fi
  echo "ULTRON online (PID=$SERVER_PID): http://127.0.0.1:$PORT"
fi

if [ "$NO_BROWSER" -eq 0 ]; then
  if [ "$WITH_DESKTOP_UI" -eq 1 ]; then
    "$ROOT/Ultrons.Runtime/scripts/launch-desktop-ui.sh" --port "$PORT" || true
  elif [ "$WITH_BROWSER" -eq 1 ] && command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    xdg-open "http://127.0.0.1:$PORT" >/dev/null 2>&1 || true
  fi
fi
