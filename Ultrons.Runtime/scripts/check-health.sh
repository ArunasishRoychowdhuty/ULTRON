#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$PATH"
PORT="${ULTRON_PORT:-8765}"

if command -v node >/dev/null 2>&1; then
  echo "[OK] Node.js $(node -v)"
else
  echo "[FAIL] Node.js missing"
  exit 1
fi

if [ -f "$ROOT/Ultrons.Interface/control-center/server/server.mjs" ]; then
  echo "[OK] ULTRON server source"
else
  echo "[FAIL] ULTRON server source missing"
  exit 1
fi

node - "$PORT" <<'EOF'
const port = process.argv[2] || "8765";
const base = `http://127.0.0.1:${port}`;
try {
  const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) }).then(r => r.json());
  console.log(`[OK] ULTRON HTTP service: ${health.name} v${health.version} (dataDir=${health.dataDirectory})`);
  const state = await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  console.log(`[OK] Memory ${state.memory.length} | Skills ${state.skills.length} | Tasks ${state.tasks.length} | Missions ${state.missions.length}`);
  console.log(`[INFO] Provider mode ${state.providers.mode}; cloud configured=${state.providers.cloud.configured}; local configured=${state.providers.local.configured}`);
  const eng = await fetch(`${base}/api/engine/status`, { signal: AbortSignal.timeout(15000) }).then(r => r.json());
  const subCount = Array.isArray(eng.antigravitySdk?.runtimeSubagents) ? eng.antigravitySdk.runtimeSubagents.length : 0;
  console.log(`[INFO] AGY SDK=${eng.antigravitySdk?.ok} (runtimeSubagents=${subCount}) | GitRepo=${eng.git?.repoInitialized} | AuditValid=${eng.auditChain?.valid} | Runtime=${eng.runtimeHealth?.resourceHealth?.status || eng.runtimeHealth?.status}`);
} catch (err) {
  console.error(`[FAIL] ULTRON server is not reachable at ${base}: ${err.message}`);
  process.exit(1);
}
EOF
