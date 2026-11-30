import assert from "node:assert/strict";
import fs from "node:fs";
import { WIN_AGENT_EXE, runNativeAgentCommand, getNativeAgentStatus, shutdownNativeAgent } from "../core/desktop/native-client.mjs";

if (process.platform !== "win32" || !fs.existsSync(WIN_AGENT_EXE)) {
  console.log("SKIP: native-client integration test requires the Windows native agent executable.");
} else {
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
    assert.equal(getNativeAgentStatus().processRunning, true, "native process should remain alive between requests");
    assert.equal(getNativeAgentStatus().queuedOrRunning, false, "no request should remain pending");

    const stopped = await shutdownNativeAgent();
    assert.equal(stopped.stopped, true);
    assert.equal(getNativeAgentStatus().processRunning, false, "explicit shutdown should close the native process");
    console.log("PASS: persistent native JSON-line client, serialized concurrent requests, and graceful shutdown.");
  } finally {
    await shutdownNativeAgent();
  }
}
