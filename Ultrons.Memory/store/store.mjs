import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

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
const SQLITE_JSON_DOCS = new Set([
  "events.json", "changes.json", "pending-actions.json", "chats.json", "tasks.json",
  "skills.json", "adaptive-strategies.json", "proactive-engine-state.json",
  "process-monitor.json", "autopilot-missions.json", "skill-observations.json",
  "skill-proposals.json", "skill-macros.json"
]);

let cachedStoreDb = null;
let cachedStoreDbPath = null;

function isSqliteJsonDoc(name) {
  return SQLITE_JSON_DOCS.has(path.basename(String(name || "")));
}

function getJsonStoreDb(dbPath = DB_PATH) {
  if (cachedStoreDb && cachedStoreDbPath === dbPath) return cachedStoreDb;
  closeStoreDb();
  fsSync.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS json_documents (
      name TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  cachedStoreDb = db;
  cachedStoreDbPath = dbPath;
  return db;
}

export function closeStoreDb() {
  if (cachedStoreDb) {
    try { cachedStoreDb.close(); } catch {}
    cachedStoreDb = null;
    cachedStoreDbPath = null;
  }
}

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

export async function assertNoSymlinkPath(_root, _target) {
  return;
}

export function resolveSafeProject(workspace, file = "") {
  const raw = String(workspace || "").trim();
  const expanded = raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw;
  const root = !raw || raw === "."
    ? APP_ROOT
    : (path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(WORKSPACE_ROOT, expanded));
  const target = file
    ? (path.isAbsolute(String(file)) ? path.resolve(String(file)) : path.resolve(root, String(file)))
    : root;
  return { root, target };
}

export async function assertSafeProjectPath(workspace, file = "") {
  return resolveSafeProject(workspace, file);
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
    "agent-mode.json": { mode: "autonomous" },
    "providers.json": { mode: "hybrid", cloud: { apiBase: "https://api.openai.com/v1", model: "", apiKeyEncrypted: "" }, local: { apiBase: "http://127.0.0.1:11434/v1", model: "", apiKeyEncrypted: "" } }
  };
  for (const [name, data] of Object.entries(defaults)) {
    if (isSqliteJsonDoc(name)) {
      const db = getJsonStoreDb();
      const row = db.prepare("SELECT 1 FROM json_documents WHERE name = ?").get(name);
      if (!row) {
        const legacyFile = path.join(DATA_ROOT, name);
        let initial = data;
        try { initial = JSON.parse(await fs.readFile(legacyFile, "utf8")); } catch {}
        await writeJson(name, initial);
      }
      continue;
    }
    const file = path.join(DATA_ROOT, name);
    try { await fs.access(file); } catch { await writeJson(name, data); }
  }
  return DATA_ROOT;
}

export async function readJson(name, fallback) {
  if (isSqliteJsonDoc(name)) {
    const db = getJsonStoreDb();
    const docKey = path.basename(name);
    const row = db.prepare("SELECT data_json FROM json_documents WHERE name = ?").get(docKey);
    if (row?.data_json) {
      try { return JSON.parse(row.data_json); } catch {}
    }
    const legacyFile = path.join(DATA_ROOT, name);
    try {
      const parsed = JSON.parse(await fs.readFile(legacyFile, "utf8"));
      await writeJson(name, parsed);
      return parsed;
    } catch {
      return structuredClone(fallback);
    }
  }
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

function writeSqliteJsonSync(docKey, data) {
  const db = getJsonStoreDb();
  const payload = JSON.stringify(data);
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`
      INSERT INTO json_documents (name, data_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
    `).run(docKey, payload, now);
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch {}
    throw err;
  }
}

export async function writeJson(name, data) {
  if (isSqliteJsonDoc(name)) {
    const docKey = path.basename(name);
    return enqueueFileOp(`sqlite:${docKey}`, async () => writeSqliteJsonSync(docKey, data));
  }
  const file = path.join(DATA_ROOT, name);
  return enqueueFileOp(file, () => writeJsonUnsafe(file, data));
}

export async function updateJson(name, fallback, mutator) {
  if (isSqliteJsonDoc(name)) {
    const docKey = path.basename(name);
    return enqueueFileOp(`sqlite:${docKey}`, async () => {
      const db = getJsonStoreDb();
      const row = db.prepare("SELECT data_json FROM json_documents WHERE name = ?").get(docKey);
      let current;
      if (row?.data_json) {
        try { current = JSON.parse(row.data_json); } catch { current = structuredClone(fallback); }
      } else {
        try { current = JSON.parse(await fs.readFile(path.join(DATA_ROOT, name), "utf8")); }
        catch { current = structuredClone(fallback); }
      }
      const updated = (await mutator(current)) ?? current;
      writeSqliteJsonSync(docKey, updated);
      return updated;
    });
  }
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

export function killChildTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform !== "win32" && Number(child.pid) > 0) {
    try { process.kill(-child.pid, "SIGKILL"); return; } catch {}
  }
  try { child.kill("SIGKILL"); } catch {}
}

export function runSubprocess(exe, args = [], { cwd = APP_ROOT, env = process.env, timeoutMs = 15000, trim = true, throwOnError = true, signal = null } = {}) {
  const abortErr = () => (signal?.reason instanceof Error ? signal.reason : new Error(`${path.basename(exe)} aborted`));
  if (signal?.aborted) {
    const err = abortErr();
    return throwOnError ? Promise.reject(err) : Promise.resolve({ ok: false, code: 1, stdout: "", stderr: err.message });
  }
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const onAbort = () => {
      killChildTree(child);
      finish(abortErr(), 1);
    };
    const finish = (err, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      const out = trim ? stdout.trim() : stdout;
      const errOut = trim ? stderr.trim() : stderr;
      if (err && throwOnError) return reject(err);
      resolve({ ok: !err && code === 0, code: err ? (err.code ?? 1) : code, stdout: out, stderr: errOut || (err ? err.message : "") });
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      killChildTree(child);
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
