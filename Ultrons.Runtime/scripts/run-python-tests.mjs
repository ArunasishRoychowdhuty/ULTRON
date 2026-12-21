import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, resolveVenvPython } from "../../Ultrons.Memory/store/store.mjs";

const py = resolveVenvPython(APP_ROOT);
if (!fs.existsSync(py)) {
  console.error("Python virtualenv not found:", py);
  process.exit(1);
}

const suites = [
  "Ultrons.Execution/engines/voice-engine/tests"
];

const noProxy = Array.from(new Set([
  ...String(process.env.NO_PROXY || process.env.no_proxy || "").split(",").map(s => s.trim()).filter(Boolean),
  "127.0.0.1", "localhost", "::1"
])).join(",");

const res = spawnSync(py, ["-m", "pytest", "-v", ...suites], {
  cwd: APP_ROOT,
  stdio: "inherit",
  env: {
    ...process.env,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    PYTHONUNBUFFERED: "1"
  }
});

process.exit(res.status ?? 1);
