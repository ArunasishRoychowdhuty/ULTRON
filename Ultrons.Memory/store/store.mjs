import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

export const APP_ROOT = path.resolve(import.meta.dirname, "../..");

export function getDefaultDataRoot() {
  const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdgData, "ultron");
}

export function resolveVenvPython(appRoot = APP_ROOT) {
  const override = process.env.ULTRON_PYTHON || process.env.ULTRON_PYTHON_EXE;
  if (override) return override;
  const candidate = path.join(appRoot, ".venv", "bin", "python");
  if (!fsSync.existsSync(candidate)) {
    const py3 = path.join(appRoot, ".venv", "bin", "python3");
    if (fsSync.existsSync(py3)) return py3;
  }
  return candidate;
}

export function resolveVenvBin(name, appRoot = APP_ROOT) {
  return path.join(appRoot, ".venv", "bin", name);
}

export const DATA_ROOT = process.env.ULTRON_DATA_DIR
  ? path.resolve(process.env.ULTRON_DATA_DIR)
  : getDefaultDataRoot();
export const WORKSPACE_ROOT = path.join(APP_ROOT, "Ultrons.Runtime", "workspaces", "projects");
export const PENDING_ROOT = path.join(DATA_ROOT, "pending");
export const CHANGE_BACKUPS_ROOT = path.join(DATA_ROOT, "change-backups");
export const DB_PATH = path.join(DATA_ROOT, "ultron.db");

const writeQueues = new Map();
const SHARED_LOCK_FILES = new Set(["changes.json", "skills.json", "events.json", "pending-actions.json"]);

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
    throw new Error("Workspace must be a relative folder under Ultrons.Runtime/workspaces/projects.");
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
      {id:"skill-ultron-missions",name:"Mission Orchestration",description:"Decompose goals, coordinate the five primary agents, track dependencies, and synthesize verified outcomes.",category:"orchestration",agentId:"ULTRON",enabled:true},
      {id:"skill-system",name:"System Operations",description:"Inspect Ubuntu health, hardware, processes, services, packages, and approved system operations.",category:"system",agentId:"JARVIS",enabled:true},
      {id:"skill-research",name:"Web Research & Evidence",description:"Research websites and technical sources, extract evidence, compare findings, and report uncertainty.",category:"research",agentId:"MAYA",enabled:true},
      {id:"skill-coding",name:"Software Engineering",description:"Inspect repositories, implement code changes, debug, build, test, and verify results.",category:"coding",agentId:"FRIDAY",enabled:true},
      {id:"skill-prerona-conversation",name:"Conversational & Daily Workflows",description:"Handle Bengali and English conversation, personal routines, preferences, and everyday goal workflows.",category:"conversation",agentId:"PRERONA",enabled:true}
    ]},
    "tasks.json": { items: [] },
    "events.json": { items: [] },
    "changes.json": { items: [] },
    "pending-actions.json": { items: [] },
    "agent-mode.json": { mode: "normal" },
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

export function assertKillSwitchInactive(scope = "automation") {
  if (fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error(`ULTRON emergency kill-switch is active; ${scope} actions are blocked.`);
  }
}

export function runSubprocess(exe, args = [], { cwd = APP_ROOT, env = process.env, timeoutMs = 15000, trim = true, throwOnError = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const finish = (err, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const out = trim ? stdout.trim() : stdout;
      const errOut = trim ? stderr.trim() : stderr;
      if (err && throwOnError) return reject(err);
      resolve({ ok: !err && code === 0, code: err ? (err.code ?? 1) : code, stdout: out, stderr: errOut || (err ? err.message : "") });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error(`${path.basename(exe)} timed out after ${timeoutMs} ms`), 1);
    }, timeoutMs);
    child.stdout?.on("data", d => { stdout += d.toString(); });
    child.stderr?.on("data", d => { stderr += d.toString(); });
    child.on("error", err => finish(err, 1));
    child.on("close", code => finish(null, code));
  });
}

export async function appendChangeRecords(records, maxSettled = 100) {
  const list = Array.isArray(records) ? records : [records];
  if (!list.length) return;
  await updateJson("changes.json", { items: [] }, db => {
    if (!db || !Array.isArray(db.items)) db = { items: [] };
    for (const item of list) db.items.unshift(item);
    const pending = db.items.filter(x => x?.status === "pending");
    const settled = db.items.filter(x => x?.status !== "pending").slice(0, maxSettled);
    db.items = [...pending, ...settled];
    return db;
  });
}
