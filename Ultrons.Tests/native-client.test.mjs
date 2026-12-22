import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  LINUX_AGENT_EXE,
  runNativeAgentCommand,
  getNativeAgentStatus,
  releaseNativeInputs,
  shutdownNativeAgent
} from "../Ultrons.Execution/desktop/native-client.mjs";

assert.ok(fs.existsSync(LINUX_AGENT_EXE), "Rust native agent binary must exist");

try {
  // Concurrent callers must be serialized over the same native --stdio process.
  const [metricsA, windows, metricsB] = await Promise.all([
    runNativeAgentCommand("metrics", {}, { timeoutMs: 7000 }),
    runNativeAgentCommand("windows", {}, { timeoutMs: 9000 }),
    runNativeAgentCommand("metrics", {}, { timeoutMs: 7000 })
  ]);

  assert.ok(metricsA.totalRamGB > 0, "metrics must report installed RAM");
  assert.ok(metricsB.totalRamGB > 0, "second metrics request must complete");
  assert.equal(typeof metricsA.foregroundHwnd, "number");
  assert.equal(windows.ok, true);
  assert.ok(Array.isArray(windows.windows), "window enumeration must return an array");
  assert.equal(getNativeAgentStatus().processRunning, true, "native Linux process should remain alive between requests");
  assert.equal(getNativeAgentStatus().queuedOrRunning, false, "no request should remain pending");

  // Verify expectedHwnd guard rejects invalid live target + explicit emergency release works cleanly
  const badKey = await runNativeAgentCommand("key_combo", { combo: "RIGHT", durationMs: 120, expectedHwnd: 999999, dryRun: false }, { timeoutMs: 4000 });
  assert.equal(badKey.ok, false, "Linux expectedHwnd guard must reject invalid window ID on live key_combo");
  assert.equal(badKey.eventsSent, 0);

  const rel = await releaseNativeInputs({ trackedOnly: false, target: "RIGHT" });
  assert.equal(rel.ok, true, "releaseNativeInputs must succeed cleanly");
  assert.equal(rel.released, true, "explicit target RIGHT must acknowledge release");

  // Verify BOTH Node timeout AND abrupt child crash auto-run `release-inputs RIGHT`
  const stubDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ultron-linux-timeout-stub-"));
  try {
    const logFile = path.join(stubDir, "release.log");
    const stubExe = path.join(stubDir, "stub_agent.mjs");
    await fsp.writeFile(
      stubExe,
      `#!${process.execPath}
import fs from "node:fs";
import readline from "node:readline";
if (process.argv[2] === "release-inputs") {
  const tgt = process.argv[3] || "";
  fs.appendFileSync(${JSON.stringify(logFile)}, "RELEASE:" + tgt + "\\n");
  console.log(JSON.stringify({ ok: true, dryRun: false, aborted: false, released: true, eventsSent: 1, dispatchLatencyMs: 0.1, error: "" }));
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", line => {
  if (line.includes('"CRASH"')) setTimeout(() => process.exit(42), 60);
});
setTimeout(() => {}, 10000);
`,
      { encoding: "utf8", mode: 0o755 }
    );
    await fsp.chmod(stubExe, 0o755);
    await new Promise((resolve, reject) => {
      const script = [
        "import assert from 'node:assert/strict';",
        "const m = await import('./Ultrons.Execution/desktop/native-client.mjs');",
        "await assert.rejects(() => m.runNativeAgentCommand('key_combo', { combo: 'RIGHT', durationMs: 2500, dryRun: false }, { timeoutMs: 550 }), /timed out/i);",
        "await assert.rejects(() => m.runNativeAgentCommand('key_combo', { combo: 'CRASH', durationMs: 2500, dryRun: false }, { timeoutMs: 5000 }), /Native agent exited \\(code=42/i);",
        "process.exit(0);"
      ].join(" ");
      execFile(process.execPath, ["--input-type=module", "-e", script], {
        cwd: process.cwd(),
        env: { ...process.env, ULTRON_LINUX_AGENT_EXE: stubExe },
        timeout: 15000
      }, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || stdout || err.message));
        else resolve({ stdout, stderr });
      });
    });
    const recorded = await fsp.readFile(logFile, "utf8");
    assert.match(recorded, /RELEASE:RIGHT/, "Timeout mid-key_combo must auto-dispatch emergency release-inputs with exact key target");
    assert.match(recorded, /RELEASE:CRASH/, "Unexpected nonzero child exit mid-input must auto-dispatch emergency release-inputs before rejecting");
  } finally {
    await fsp.rm(stubDir, { recursive: true, force: true }).catch(() => {});
  }

  const stopped = await shutdownNativeAgent();
  assert.equal(stopped.stopped, true);
  assert.equal(getNativeAgentStatus().processRunning, false, "explicit shutdown should close the native process");
  console.log("PASS: Linux native client --stdio serialization, release-inputs failsafe, and lifecycle verified.");
} finally {
  await shutdownNativeAgent().catch(() => {});
}
