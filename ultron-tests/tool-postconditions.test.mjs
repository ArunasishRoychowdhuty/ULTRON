import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyWindowsUserFileMutation, verifyToolPostcondition, verifyProcessPidAbsent } from "../ultron-core/ultron-tools/postcondition-verifiers.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-postconditions-"));
try {
  const createdDir = path.join(root, "created");
  await fs.mkdir(createdDir);
  const mkdirCheck = await verifyWindowsUserFileMutation({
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
  const copyCheck = await verifyWindowsUserFileMutation({
    args: { action: "copy" },
    result: { ok: true, action: "copy", from: source, to: copy }
  });
  assert.equal(copyCheck.ok, true);
  assert.equal(copyCheck.evidence.contentHashCompared, false);

  const mismatch = path.join(root, "mismatch.txt");
  await fs.writeFile(mismatch, "different-size", "utf8");
  const mismatchCheck = await verifyWindowsUserFileMutation({
    args: { action: "copy" },
    result: { ok: true, action: "copy", from: source, to: mismatch }
  });
  assert.equal(mismatchCheck.ok, false);

  const moved = path.join(root, "moved.txt");
  await fs.rename(copy, moved);
  const moveCheck = await verifyWindowsUserFileMutation({
    args: { action: "move" },
    result: { ok: true, action: "move", from: copy, to: moved }
  });
  assert.equal(moveCheck.ok, true);

  const renameCheck = await verifyWindowsUserFileMutation({
    args: { action: "rename" },
    result: { ok: true, action: "rename", from: copy, to: moved }
  });
  assert.equal(renameCheck.ok, true);

  const trashed = path.join(root, "trashed.txt");
  await fs.writeFile(trashed, "to recycle", "utf8");
  await fs.rm(trashed);
  const trashCheck = await verifyWindowsUserFileMutation({
    args: { action: "trash" },
    result: { ok: true, action: "trash", path: trashed, recycleBin: true }
  });
  assert.equal(trashCheck.ok, true);
  assert.equal(trashCheck.evidence.recycleBinContentsEnumerated, false);

  const installed = await verifyToolPostcondition("windows_winget", {
    args: { action: "install", id: "VideoLAN.VLC" },
    result: { ok: true, action: "install", id: "VideoLAN.VLC" },
    runner: async (exe, args) => {
      assert.equal(exe, "winget.exe");
      assert.deepEqual(args.slice(0, 4), ["list", "--exact", "--id", "VideoLAN.VLC"]);
      return { code: 0, stdout: [
        "Name             Id           Version Source",
        "---------------------------------------------",
        "VLC media player VideoLAN.VLC 3.0.21   winget"
      ].join("\n") };
    }
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.evidence.packageId, "VideoLAN.VLC");
  assert.equal(installed.evidence.version, "3.0.21");

  const notInstalled = await verifyToolPostcondition("windows_winget", {
    args: { action: "install", id: "VideoLAN.VLC" },
    result: { ok: true, action: "install", id: "VideoLAN.VLC" },
    runner: async () => ({ code: 0, stdout: "No installed package matched the input criteria." })
  });
  assert.equal(notInstalled.ok, false);
  assert.equal(notInstalled.evidence.installed, false);

  const unavailableInventory = await verifyToolPostcondition("windows_winget", {
    args: { action: "install", id: "VideoLAN.VLC" },
    result: { ok: true, action: "install", id: "VideoLAN.VLC" },
    runner: async () => ({ code: 1, stdout: "", stderr: "no source" })
  });
  assert.equal(unavailableInventory.ok, false);
  assert.equal(unavailableInventory.evidence.commandSucceeded, false);

  const dryWinget = await verifyToolPostcondition("windows_winget", {
    args: { action: "install", id: "VideoLAN.VLC", dryRun: true },
    result: { ok: true, dryRun: true }
  });
  assert.equal(dryWinget, null);

  await assert.rejects(
    () => verifyToolPostcondition("windows_winget", {
      args: { action: "install", id: "bad && command" },
      result: { ok: true }
    }),
    /valid exact WinGet package ID/i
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
  const stoppedCheck = await verifyToolPostcondition("windows_processes", {
    args: { action: "stop", pid: liveChild.pid },
    result: { ok: true, action: "stop", pid: liveChild.pid }
  });
  assert.equal(stoppedCheck.ok, true);
  assert.equal(stoppedCheck.evidence.processAbsent, true);

  const dryStopCheck = await verifyToolPostcondition("windows_processes", {
    args: { action: "stop", pid: liveChild.pid, dryRun: true },
    result: { ok: true, dryRun: true, pid: liveChild.pid }
  });
  assert.equal(dryStopCheck, null);
  assert.equal(verifyProcessPidAbsent(0).ok, false);

  const dryRun = await verifyWindowsUserFileMutation({
    args: { action: "mkdir", dryRun: true },
    result: { ok: true, dryRun: true, action: "mkdir", path: path.join(root, "not-created") }
  });
  assert.equal(dryRun, null);
  assert.equal(await verifyWindowsUserFileMutation({ args: { action: "list" }, result: {} }), null);
  console.log("PASS: Windows user-file mutation postcondition verifiers");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
