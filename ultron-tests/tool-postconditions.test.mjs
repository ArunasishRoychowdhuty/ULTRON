import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyWindowsUserFileMutation } from "../ultron-core/ultron-tools/postcondition-verifiers.mjs";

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
