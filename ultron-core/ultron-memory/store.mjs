import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

export const APP_ROOT = path.resolve(import.meta.dirname, "../..");
export const DATA_ROOT = process.env.ULTRON_DATA_DIR
  ? path.resolve(process.env.ULTRON_DATA_DIR)
  : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "ULTRON");
export const WORKSPACE_ROOT = path.join(APP_ROOT, "ultron-workspaces", "projects");
export const PENDING_ROOT = path.join(DATA_ROOT, "pending");
export const CHANGE_BACKUPS_ROOT = path.join(DATA_ROOT, "change-backups");
export const DB_PATH = path.join(DATA_ROOT, "ultron.db");

const writeQueues = new Map();
const SHARED_LOCK_FILES = new Set(["changes.json", "skills.json", "events.json"]);

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function withSharedFileLock(file, fn, timeoutMs = 5000) {
  const base = path.basename(file);
  if (!SHARED_LOCK_FILES.has(base)) return fn();
  const locksDir = path.join(DATA_ROOT, "locks");
  await fs.mkdir(locksDir, { recursive: true });
  const sentinel = path.join(locksDir, `json-${base}.active.json`);
  const deadline = Date.now() + timeoutMs;
  let handle = null;
  while (true) {
    try {
      handle = await fs.open(sentinel, "wx");
      await handle.writeFile(JSON.stringify({ owner: "ultron-node", pid: process.pid, acquiredAt: new Date().toISOString() }), "utf8");
      await handle.close();
      handle = null;
      break;
    } catch (err) {
      if (handle) { await handle.close().catch(() => {}); handle = null; }
      if (err?.code !== "EEXIST") throw err;
      let stale = false;
      try {
        const meta = JSON.parse(await fs.readFile(sentinel, "utf8"));
        const ageMs = meta.acquiredAt ? (Date.now() - Date.parse(meta.acquiredAt)) : 0;
        if ((meta.pid && !isPidAlive(Number(meta.pid))) || ageMs > 30000) stale = true;
      } catch {
        const st = await fs.stat(sentinel).catch(() => null);
        if (!st || (Date.now() - st.mtimeMs) > 5000) stale = true;
      }
      if (stale) {
        await fs.rm(sentinel, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for shared JSON lock (${base}).`);
      await new Promise(r => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    await fs.rm(sentinel, { force: true }).catch(() => {});
  }
}

function enqueueFileOp(key, fn) {
  const prev = writeQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => withSharedFileLock(key, fn));
  writeQueues.set(key, next);
  next.finally(() => {
    if (writeQueues.get(key) === next) writeQueues.delete(key);
  });
  return next;
}

export async function atomicRename(tmp, file) {
  const retryable = new Set(["EPERM", "EBUSY", "EACCES"]);
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (err) {
      if (!retryable.has(err.code) || attempt === 5) throw err;
      await new Promise(r => setTimeout(r, 25 * (attempt + 1)));
    }
  }
}

export async function assertNoSymlinkPath(root, target) {
  const rootInfo = await fs.lstat(root);
  if (rootInfo.isSymbolicLink()) throw new Error("Workspace root cannot be a symbolic link.");
  const relative = path.relative(root, target);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Target escapes workspace.");
  }
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let info = null;
    try { info = await fs.lstat(current); } catch (err) { if (err.code !== "ENOENT") throw err; }
    if (info?.isSymbolicLink()) throw new Error("Symbolic links are not allowed in project workspaces.");
  }
}

export function resolveSafeProject(workspace, file = "") {
  if (!workspace || workspace === "." || path.isAbsolute(workspace) || /^[A-Za-z]:/.test(workspace) || workspace.split(/[\\/]/).some(x => x === "..")) {
    throw new Error("Workspace must be a relative folder under ultron-workspaces/projects.");
  }
  const root = path.resolve(WORKSPACE_ROOT, workspace);
  const rel = path.relative(WORKSPACE_ROOT, root);
  if (!rel || rel === "." || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new Error("Workspace escapes project root.");
  }
  const target = file ? path.resolve(root, file) : root;
  const f = path.relative(root, target);
  if (f === ".." || f.startsWith(".." + path.sep) || path.isAbsolute(f)) {
    throw new Error("File path escapes workspace.");
  }
  return { root, target };
}

export async function assertSafeProjectPath(workspace, file = "") {
  const resolved = resolveSafeProject(workspace, file);
  await assertNoSymlinkPath(resolved.root, resolved.target);
  return resolved;
}

export async function ensureStore() {
  for (const p of [DATA_ROOT, PENDING_ROOT, CHANGE_BACKUPS_ROOT, WORKSPACE_ROOT]) await fs.mkdir(p, { recursive: true });
  const defaults = {
    "memory.json": { items: [] },
    "chats.json": { items: [] },
    "skills.json": { items: [
      {id:"skill-system",name:"System Operations",description:"Safely inspect PC status and launch allowlisted applications.",category:"system",enabled:true},
      {id:"skill-coding",name:"Software Engineering",description:"Plan, inspect and propose code changes for owner approval.",category:"coding",enabled:true},
      {id:"skill-research",name:"Research & Analysis",description:"Structure research, identify uncertainty and review evidence.",category:"research",enabled:true}
    ]},
    "tasks.json": { items: [] },
    "events.json": { items: [] },
    "changes.json": { items: [] },
    "providers.json": { mode: "hybrid", cloud: { apiBase: "https://api.openai.com/v1", model: "", apiKeyEncrypted: "" }, local: { apiBase: "http://127.0.0.1:11434/v1", model: "", apiKeyEncrypted: "" } }
  };
  for (const [name, data] of Object.entries(defaults)) {
    const file = path.join(DATA_ROOT, name);
    try { await fs.access(file); } catch { await writeJson(name, data); }
  }
  return DATA_ROOT;
}

export async function readJson(name, fallback) {
  const file = path.join(DATA_ROOT, name);
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (err) {
    if (err.code !== "ENOENT" && !(err instanceof SyntaxError)) throw err;
    if (err instanceof SyntaxError) {
      await fs.copyFile(file, `${file}.corrupt-${Date.now()}`).catch(() => {});
    }
    return structuredClone(fallback);
  }
}

async function writeJsonUnsafe(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await atomicRename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function writeJson(name, data) {
  const file = path.join(DATA_ROOT, name);
  return enqueueFileOp(file, () => writeJsonUnsafe(file, data));
}

export async function updateJson(name, fallback, mutator) {
  const file = path.join(DATA_ROOT, name);
  return enqueueFileOp(file, async () => {
    const current = await readJson(name, fallback);
    const updated = (await mutator(current)) ?? current;
    await writeJsonUnsafe(file, updated);
    return updated;
  });
}

export async function logEvent(type, message, detail = {}) {
  await updateJson("events.json", { items: [] }, db => {
    if (!db || !Array.isArray(db.items)) db = { items: [] };
    db.items.unshift({ id: randomUUID(), type, message, detail, at: new Date().toISOString() });
    db.items = db.items.slice(0, 300);
    return db;
  });
}
