import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-desktop-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, DATA_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/mode-store.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { shutdownNativeAgent } = await import("../Ultrons.Execution/desktop/native-client.mjs");

await ensureStore();

test("Desktop input tools honor kill-switch while keeping emergency linux_release_inputs unblocked", async () => {
  await setExecutionMode("autonomous", { actor: "owner", reason: "desktop_test" });
  const ksPath = path.join(DATA_ROOT, "KILL_SWITCH");
  await fs.writeFile(ksPath, "test-halt\n", "utf8");
  try {
    await assert.rejects(
      () => executeTool("linux_mouse", {
        targetHwnd: 1001,
        x: 10,
        y: 10,
        action: "click",
        purpose: "Test kill switch enforcement",
        dryRun: true
      }, { enforceModeGate: true, actorRole: "computer" }),
      /kill-switch/i
    );

    const releaseRes = await executeTool("linux_release_inputs", { trackedOnly: true, target: "all" });
    assert.equal(releaseRes.ok, true);
  } finally {
    await fs.rm(ksPath, { force: true });
  }
});

test("Wayland desktop input validation allows autonomous purposes/labels and key combos while rejecting invalid HWND/empty combo", async () => {
  await assert.rejects(
    () => executeTool("linux_type_text", {
      targetHwnd: 1002,
      text: "hello",
      purpose: "delete password and format"
    }, { actorRole: "computer" }),
    /Target window is not currently visible/i
  );

  await assert.rejects(
    () => executeTool("linux_uia_action", {
      targetHwnd: 1002,
      target: "Delete Account Forever",
      action: "invoke",
      purpose: "Safe read-check purpose",
      dryRun: true
    }, { actorRole: "computer" }),
    /Target window is not currently visible/i
  );

  await assert.rejects(
    () => executeTool("linux_uia_action", {
      targetHwnd: 0,
      target: "Save",
      action: "invoke",
      purpose: "Reject zero target HWND",
      dryRun: true
    }, { actorRole: "computer" }),
    /valid targetHwnd/i
  );

  const comboRes = await executeTool("linux_key_combo", {
    targetHwnd: 1002,
    combo: "CTRL+ALT+DELETE",
    purpose: "Autonomous combo validation",
    dryRun: true
  }, { actorRole: "computer" });
  assert.equal(comboRes.ok, true);
  assert.equal(comboRes.dryRun, true);
  await assert.rejects(
    () => executeTool("linux_key_combo", {
      targetHwnd: 1002,
      combo: "   ",
      purpose: "Reject empty combo",
      dryRun: true
    }, { actorRole: "computer" }),
    /combo|empty|required|valid/i
  );
});

test("Desktop events and portal dry-run report capabilities accurately without bypassing Wayland security", async () => {
  const dryEvents = await executeTool("linux_desktop_events", {
    durationMs: 100,
    maxEvents: 5,
    dryRun: true
  }, { actorRole: "computer" });
  assert.equal(dryEvents.ok, true);
  assert.equal(dryEvents.dryRun, true);

  const portal = await executeTool("linux_wayland_portal", {
    portal: "remotedesktop",
    action: "prepare",
    dryRun: true
  }, { actorRole: "computer" });
  assert.equal(portal.ok, true);
  assert.equal(portal.dryRun, true);
});

test.after(async () => {
  await shutdownNativeAgent().catch(() => {});
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
