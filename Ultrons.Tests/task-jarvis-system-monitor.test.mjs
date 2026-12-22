import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-jarvis-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { summarizeProcessRows } = await import("../Ultrons.Execution/system/process-monitor.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");

await ensureStore();

test("JARVIS Linux process monitor tracks Linux services/daemons and detects duplicates cleanly", () => {
  const summary = summarizeProcessRows([
    { pid: 101, name: "node", ramMB: 120 },
    { pid: 102, name: "node", ramMB: 95 },
    { pid: 201, name: "ollama", ramMB: 2048 },
    { pid: 301, name: "pipewire", ramMB: 14 },
    { pid: 999, name: "unrelated_random_bin", ramMB: 5 }
  ]);
  assert.equal(summary.processCount, 4);
  assert.deepEqual(summary.duplicates, [{ name: "node", count: 2, pids: [101, 102] }]);
  assert.equal(summary.processes.some(p => p.name === "unrelated_random_bin"), false);
});

test("JARVIS Linux system diagnostics executes health check and queries services without allowlist blocks while rejecting invalid unit syntax", async () => {
  const jarvis = await agentRuntimeManager.initializeAgent("JARVIS");
  assert.equal(jarvis.runtimeState, "ready");
  assert.ok(jarvis.checks.totalMemGb > 0);
  assert.equal(jarvis.checks.nativeBinaryExists, true);

  const svcRes = await executeTool("privileged_service_query", { service: "evil-arbitrary-daemon" }, { actorRole: "system" });
  assert.equal(svcRes.ok, true);
  await assert.rejects(
    () => executeTool("privileged_service_query", { service: "; rm -rf /" }, { actorRole: "system" }),
    /Invalid systemd service/i
  );

  const health = await agentRuntimeManager.checkSystemHealthAndAlert();
  assert.ok(health.totalMemGb > 0);
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
