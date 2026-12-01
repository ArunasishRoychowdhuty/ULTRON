import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readJson, updateJson, logEvent, CHANGE_BACKUPS_ROOT, atomicRename } from "../../../../ultron-core/ultron-memory/store.mjs";
import { appendAuditEntry } from "../../../../ultron-core/ultron-memory/memory-db.mjs";
import { assertSafeProjectPath, assertSafeSelfEditPath } from "../../../../ultron-core/ultron-tools/tools.mjs";
import { buildUnifiedDiff } from "../../../../ultron-core/ultron-tools/diff.mjs";
import { send } from "../http-utils.mjs";

const inFlightChanges = new Set();

async function resolveChangeTarget(workspace, file) {
  if (workspace === "ultron-self") {
    return assertSafeSelfEditPath(file);
  }
  return assertSafeProjectPath(workspace, file);
}

export async function buildPendingChangeView(item) {
  const { content, ...meta } = item;
  let original = null;
  try {
    const { target } = await resolveChangeTarget(item.workspace, item.file);
    original = await fs.readFile(target, "utf8").catch(() => null);
  } catch {
    original = null;
  }
  const diffInfo = buildUnifiedDiff(original, content, item.file);
  return {
    ...meta,
    diff: diffInfo.unified,
    added: diffInfo.added,
    removed: diffInfo.removed,
    isNewFile: diffInfo.isNewFile,
    contentLength: content.length,
    content,
    preview: diffInfo.unified
  };
}

export async function handleChangeRoutes(req, res, url) {
  if (req.method !== "POST" || !url.pathname.startsWith("/api/changes/")) return false;
  const parts = url.pathname.split("/");
  const id = parts[3];
  const action = parts[4];
  if (!id) {
    send(res, 404, { error: "Change proposal not found." });
    return true;
  }
  if (inFlightChanges.has(id)) {
    send(res, 409, { error: "This change proposal is already being processed." });
    return true;
  }
  inFlightChanges.add(id);
  try {
    const db = await readJson("changes.json", { items: [] });
    const item = db.items.find(x => x.id === id);
    if (!item) {
      send(res, 404, { error: "Change proposal not found." });
      return true;
    }

    if (action === "rollback") {
      if (item.status !== "approved") {
        send(res, 409, { error: "Only approved changes can be rolled back." });
        return true;
      }
      const { target } = await resolveChangeTarget(item.workspace, item.file);
      const currentOnDisk = await fs.readFile(target, "utf8").catch(() => null);
      const currentHash = currentOnDisk === null ? null : createHash("sha256").update(currentOnDisk).digest("hex");
      if (item.appliedHash && currentHash !== item.appliedHash) {
        send(res, 409, { error: "File was modified after approval; refusing unsafe rollback." });
        return true;
      }
      if (item.originalHash === null) {
        await fs.rm(target, { force: true });
      } else {
        if (!item.backupFile) {
          send(res, 409, { error: "No backup snapshot recorded for this change." });
          return true;
        }
        const backupPath = path.join(CHANGE_BACKUPS_ROOT, path.basename(item.backupFile));
        const priorContent = await fs.readFile(backupPath, "utf8");
        const temp = `${target}.${randomUUID()}.ultron-tmp`;
        try {
          await fs.writeFile(temp, priorContent, "utf8");
          await atomicRename(temp, target);
        } catch (err) {
          await fs.rm(temp, { force: true }).catch(() => {});
          throw err;
        }
      }
      await updateJson("changes.json", { items: [] }, latest => {
        const targetItem = latest.items.find(x => x.id === id);
        if (targetItem) {
          targetItem.status = "rolled_back";
          targetItem.rolledBackAt = new Date().toISOString();
        }
        return latest;
      });
      appendAuditEntry({ trustTier: "L3", action: "change_rolled_back", actor: "owner", detail: { id, workspace: item.workspace, file: item.file } });
      await logEvent("approval", "Owner rolled back an applied change", { workspace: item.workspace, file: item.file, id });
      send(res, 200, { ok: true, status: "rolled_back" });
      return true;
    }

    if (item.status !== "pending") {
      send(res, 404, { error: "Pending change not found." });
      return true;
    }

    if (action === "reject") {
      await updateJson("changes.json", { items: [] }, latest => {
        const targetItem = latest.items.find(x => x.id === id && x.status === "pending");
        if (targetItem) {
          targetItem.status = "rejected";
          targetItem.reviewedAt = new Date().toISOString();
        }
        return latest;
      });
      appendAuditEntry({ trustTier: "L1", action: "change_rejected", actor: "owner", detail: { id, workspace: item.workspace, file: item.file } });
      await logEvent("approval", "Owner rejected a file change", { id });
      send(res, 200, { ok: true });
      return true;
    }

    if (action === "approve") {
      const { target } = await resolveChangeTarget(item.workspace, item.file);
      const current = await fs.readFile(target, "utf8").catch(() => null);
      const hash = current === null ? null : createHash("sha256").update(current).digest("hex");
      if (hash !== item.originalHash) {
        send(res, 409, { error: "File changed since proposal. Reopen and review before approving." });
        return true;
      }
      let backupFile = null;
      if (current !== null) {
        await fs.mkdir(CHANGE_BACKUPS_ROOT, { recursive: true });
        backupFile = `${id}.bak`;
        await fs.writeFile(path.join(CHANGE_BACKUPS_ROOT, backupFile), current, "utf8");
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      const temp = `${target}.${randomUUID()}.ultron-tmp`;
      try {
        await fs.writeFile(temp, item.content, "utf8");
        await atomicRename(temp, target);
      } catch (err) {
        await fs.rm(temp, { force: true }).catch(() => {});
        throw err;
      }
      const appliedHash = createHash("sha256").update(item.content).digest("hex");
      await updateJson("changes.json", { items: [] }, latest => {
        const targetItem = latest.items.find(x => x.id === id && x.status === "pending");
        if (targetItem) {
          targetItem.status = "approved";
          targetItem.reviewedAt = new Date().toISOString();
          targetItem.backupFile = backupFile;
          targetItem.appliedHash = appliedHash;
        }
        return latest;
      });
      appendAuditEntry({ trustTier: "L3", action: "change_approved", actor: "owner", detail: { id, workspace: item.workspace, file: item.file, appliedHash } });
      await logEvent("approval", "Owner approved a staged file change", { workspace: item.workspace, file: item.file });
      send(res, 200, { ok: true, appliedHash, rollbackAvailable: true });
      return true;
    }

    send(res, 404, { error: "Unknown change action." });
    return true;
  } finally {
    inFlightChanges.delete(id);
  }
}
