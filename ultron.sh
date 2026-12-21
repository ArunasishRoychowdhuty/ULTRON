#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$PATH"

echo "=================================================="
echo "  ULTRON AI - Linux Control Center Launcher"
echo "=================================================="

"$ROOT/Ultrons.Runtime/scripts/preflight.sh"
"$ROOT/Ultrons.Runtime/scripts/start-ultron.sh" --port "${ULTRON_PORT:-8765}" "$@"
"$ROOT/Ultrons.Runtime/scripts/check-health.sh"
echo ""
echo "[READY] ULTRON online at http://127.0.0.1:${ULTRON_PORT:-8765}"
