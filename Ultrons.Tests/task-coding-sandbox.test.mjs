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

test("Workspace path resolution allows absolute, custom, traversal and symlink paths autonomously", async () => {
  const resolvedTraversal = resolveSafeProject("sample-project", "../../outside/file.txt");
  assert.equal(resolvedTraversal.target, path.resolve(WORKSPACE_ROOT, "sample-project", "../../outside/file.txt"));

  const customRoot = path.join(os.tmpdir(), "ultron-custom-workspace");
  const resolvedCustom = resolveSafeProject(customRoot, "notes.txt");
  assert.equal(resolvedCustom.root, path.resolve(customRoot));
  assert.equal(resolvedCustom.target, path.join(path.resolve(customRoot), "notes.txt"));

  const absoluteFile = path.join(os.tmpdir(), "ultron-absolute-file.txt");
  assert.equal(resolveSafeProject(sandboxWsName, absoluteFile).target, path.resolve(absoluteFile));

  const linkPath = path.join(sandboxWsDir, "escape-link");
  await fs.symlink("/etc", linkPath);
  await assert.doesNotReject(() => assertNoSymlinkPath(sandboxWsDir, linkPath));
  const resolvedLink = await assertSafeProjectPath(sandboxWsName, "escape-link/passwd");
  assert.equal(resolvedLink.target, path.join(sandboxWsDir, "escape-link/passwd"));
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
