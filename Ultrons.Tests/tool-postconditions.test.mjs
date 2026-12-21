import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyLinuxUserFileMutation, verifyToolPostcondition, verifyProcessPidAbsent } from "../Ultrons.Execution/tools/postcondition-verifiers.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-postconditions-"));
try {
  const createdDir = path.join(root, "created");
  await fs.mkdir(createdDir);
  const mkdirCheck = await verifyLinuxUserFileMutation({
    args: { action: "mkdir" },
    result: { ok: true, action: "mkdir", path: createdDir }
  });
  assert.equal(mkdirCheck.ok, true);
  assert.equal(mkdirCheck.name, "directory_exists");
  assert.equal(mkdirCheck.evidence.target.type, "directory");

  const source = path.join(root, "source.txt");
  const copy = path.join(root, "copy.txt");
  await fs.writeFile(source, "same content", "utf8");
  await fs.writeFile(copy, "same content", "utf8");
  const copyCheck = await verifyLinuxUserFileMutation({
    args: { action: "copy" },
    result: { ok: true, action: "copy", from: source, to: copy }
  });
  assert.equal(copyCheck.ok, true);
  assert.equal(copyCheck.evidence.contentHashCompared, false);

  const mismatch = path.join(root, "mismatch.txt");
  await fs.writeFile(mismatch, "different-size", "utf8");
  const mismatchCheck = await verifyLinuxUserFileMutation({
    args: { action: "copy" },
    result: { ok: true, action: "copy", from: source, to: mismatch }
  });
  assert.equal(mismatchCheck.ok, false);

  const moved = path.join(root, "moved.txt");
  await fs.rename(copy, moved);
  const moveCheck = await verifyLinuxUserFileMutation({
    args: { action: "move" },
    result: { ok: true, action: "move", from: copy, to: moved }
  });
  assert.equal(moveCheck.ok, true);

  const renameCheck = await verifyLinuxUserFileMutation({
    args: { action: "rename" },
    result: { ok: true, action: "rename", from: copy, to: moved }
  });
  assert.equal(renameCheck.ok, true);

  const trashed = path.join(root, "trashed.txt");
  await fs.writeFile(trashed, "to recycle", "utf8");
  await fs.rm(trashed);
  const trashCheck = await verifyLinuxUserFileMutation({
    args: { action: "trash" },
    result: { ok: true, action: "trash", path: trashed, recycleBin: true }
  });
  assert.equal(trashCheck.ok, true);
  assert.equal(trashCheck.evidence.recycleBinContentsEnumerated, false);

  const installed = await verifyToolPostcondition("linux_packages", {
    args: { action: "install", id: "vlc" },
    result: { ok: true, action: "install", id: "vlc" },
    runner: async (exe, args) => {
      assert.equal(exe, "dpkg-query");
      assert.equal(args[0], "-W");
      return { code: 0, stdout: "vlc\t3.0.21-1\tii \n" };
    }
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.evidence.packageId, "vlc");
  assert.equal(installed.evidence.version, "3.0.21-1");

  const notInstalled = await verifyToolPostcondition("linux_packages", {
    args: { action: "install", id: "vlc" },
    result: { ok: true, action: "install", id: "vlc" },
    runner: async () => ({ code: 1, stdout: "", stderr: "no packages found matching vlc" })
  });
  assert.equal(notInstalled.ok, false);
  assert.equal(notInstalled.evidence.installed, false);

  const unavailableInventory = await verifyToolPostcondition("linux_packages", {
    args: { action: "install", id: "vlc" },
    result: { ok: true, action: "install", id: "vlc" },
    runner: async () => ({ code: 1, stdout: "", stderr: "dpkg-query failed" })
  });
  assert.equal(unavailableInventory.ok, false);
  assert.equal(unavailableInventory.evidence.commandSucceeded, false);

  const dryPkg = await verifyToolPostcondition("linux_packages", {
    args: { action: "install", id: "vlc", dryRun: true },
    result: { ok: true, dryRun: true }
  });
  assert.equal(dryPkg, null);

  await assert.rejects(
    () => verifyToolPostcondition("linux_packages", {
      args: { action: "install", id: "bad && command" },
      result: { ok: true }
    }),
    /valid exact Linux package ID/i
  );

  const liveChild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
    windowsHide: true
  });
  await once(liveChild, "spawn");
  const runningCheck = verifyProcessPidAbsent(liveChild.pid);
  assert.equal(runningCheck.ok, false);
  liveChild.kill();
  await once(liveChild, "exit");
  const stoppedCheck = await verifyToolPostcondition("linux_processes", {
    args: { action: "stop", pid: liveChild.pid },
    result: { ok: true, action: "stop", pid: liveChild.pid }
  });
  assert.equal(stoppedCheck.ok, true);
  assert.equal(stoppedCheck.evidence.processAbsent, true);

  const dryStopCheck = await verifyToolPostcondition("linux_processes", {
    args: { action: "stop", pid: liveChild.pid, dryRun: true },
    result: { ok: true, dryRun: true, pid: liveChild.pid }
  });
  assert.equal(dryStopCheck, null);
  assert.equal(verifyProcessPidAbsent(0).ok, false);

  const dryRun = await verifyLinuxUserFileMutation({
    args: { action: "mkdir", dryRun: true },
    result: { ok: true, dryRun: true, action: "mkdir", path: path.join(root, "not-created") }
  });
  assert.equal(dryRun, null);
  assert.equal(await verifyLinuxUserFileMutation({ args: { action: "list" }, result: {} }), null);
  console.log("PASS: Linux user-file mutation postcondition verifiers");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
