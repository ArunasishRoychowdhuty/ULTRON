import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-code-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, WORKSPACE_ROOT, resolveSafeProject, assertSafeProjectPath, assertNoSymlinkPath } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { runEcosystemMission } = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");

const sandboxWsName = `_sandbox_code_test_${process.pid}_${Date.now()}`;
const sandboxWsDir = path.join(WORKSPACE_ROOT, sandboxWsName);
await ensureStore();
await fs.mkdir(sandboxWsDir, { recursive: true });

test("Workspace path traversal and symlink escapes outside sandbox workspace are blocked", async () => {
  assert.throws(() => resolveSafeProject("sample-project", "../../etc/passwd"), /escapes|outside|invalid|not allowed/i);
  assert.throws(() => resolveSafeProject("../../outside", "file.txt"), /workspace|outside|invalid/i);

  const linkPath = path.join(sandboxWsDir, "escape-link");
  await fs.symlink("/etc", linkPath);
  await assert.rejects(() => assertNoSymlinkPath(sandboxWsDir, linkPath), /Symbolic link|symlink/i);
  await assert.rejects(() => assertSafeProjectPath(sandboxWsName, "escape-link/passwd"), /Symbolic link|symlink/i);
});

test("FRIDAY codebase scan inside isolated workspace detects valid files and catches JS syntax defects", async () => {
  const brokenFile = path.join(sandboxWsDir, "broken.mjs");
  await fs.writeFile(brokenFile, "export function bad( { return 1; }\n", "utf8");

  const res = await runEcosystemMission({
    instruction: "Inspect workspace code bugs",
    workspace: sandboxWsName
  });
  assert.equal(res.ok, true);
  assert.equal(res.reports.FRIDAY.ok, true);
  assert.ok(res.reports.FRIDAY.issues.some(msg => msg.includes("broken.mjs")), "FRIDAY must detect JS syntax error in sandbox");

  await fs.writeFile(brokenFile, "export function ok() { return 1; }\n", "utf8");
  const cleanRes = await runEcosystemMission({
    instruction: "Re-verify fixed workspace code",
    workspace: sandboxWsName
  });
  assert.equal(cleanRes.ok, true);
  assert.equal(cleanRes.reports.FRIDAY.issues.length, 0);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(sandboxWsDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
