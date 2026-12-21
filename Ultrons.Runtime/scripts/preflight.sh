#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$PATH"

echo "=== ULTRON Linux Preflight ==="
if ! command -v node >/dev/null 2>&1; then
  echo "[FAIL] Node.js 22+ is required and was not found on PATH." >&2
  exit 1
fi
NODE_VER="$(node -v)"
NODE_MAJOR="${NODE_VER#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  echo "[FAIL] Node.js >= 22 required, found $NODE_VER" >&2
  exit 1
fi
echo "[OK] Node.js $NODE_VER ($(command -v node))"

PY_BIN="$ROOT/.venv/bin/python"
if [ -x "$PY_BIN" ]; then
  echo "[OK] Python venv: $($PY_BIN --version)"
else
  echo "[WARN] Python .venv not found at $PY_BIN (Antigravity/MuJoCo/Vision engines will be unavailable)"
fi

if command -v git >/dev/null 2>&1; then
  echo "[OK] Git: $(git --version)"
else
  echo "[WARN] Git not found on PATH"
fi

if command -v ollama >/dev/null 2>&1; then
  echo "[OK] Ollama installed: $(command -v ollama)"
else
  echo "[INFO] Ollama not installed (optional for local inference; Cloud mode or local OpenAI-compatible server can be configured in Control Center)"
fi

cd "$ROOT"
npm run check
echo "[OK] Syntax checks passed."
