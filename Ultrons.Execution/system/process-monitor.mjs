import fs from "node:fs/promises";
import path from "node:path";
import { DATA_ROOT, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { getNativeProcessSnapshot } from "../desktop/native-client.mjs";
import { nativeScanProcRss } from "../engines/native-fast/index.mjs";

const DEFAULT_INTERVAL_MS = 15_000;
const STATE_FILE = path.join(DATA_ROOT, "process-monitor.json");
const WATCHED_NAMES = new Set([
  "openttd",
  "photoshop",
  "creativecloud",
  "ccxprocess",
  "adobedesktopservice",
  "adobeipcbroker",
  "adobegcclient",
  "node",
  "python3",
  "ollama",
  "pipewire",
  "wireplumber",
  "gnome-shell",
  "firefox",
  "chromium",
  "chrome",
  "google-chrome",
  "code",
  "gimp",
  "blender"
]);

let timer = null;
let inFlight = false;
let lastDuplicateSignature = "";
let lastPersistedKey = "";
const state = {
  running: false,
  intervalMs: DEFAULT_INTERVAL_MS,
  checkedAt: "",
  processCount: 0,
  processes: [],
  duplicates: [],
  lastError: "",
  snapshots: []
};

function normalizeProcessName(name) {
  return String(name || "").trim().toLowerCase().replace(/\s+/g, "");
}

export function summarizeProcessRows(rows = []) {
  const processes = (Array.isArray(rows) ? rows : [])
    .filter(row => row && Number.isInteger(Number(row.pid)) && Number(row.pid) > 0 && String(row.name || "").trim())
    .map(row => ({
      pid: Number(row.pid),
      name: String(row.name).trim(),
      ramMB: Number.isFinite(Number(row.ramMB)) ? Number(row.ramMB) : 0,
      window: String(row.window || "").slice(0, 160)
    }))
    .filter(row => WATCHED_NAMES.has(normalizeProcessName(row.name)));

  const grouped = new Map();
  for (const process of processes) {
    const key = normalizeProcessName(process.name);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(process);
  }
  const duplicates = [...grouped.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([name, items]) => ({ name, count: items.length, pids: items.map(item => item.pid) }));

  return {
    processCount: processes.length,
    processes: processes.sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid),
    duplicates
  };
}

async function readProcessSnapshot() {
  const fromNative = await getNativeProcessSnapshot({ limit: 100 }).catch(() => null);
  const raw = Array.isArray(fromNative?.processes) ? fromNative.processes : (nativeScanProcRss(100) || []);
  const rows = (raw || [])
    .filter(p => WATCHED_NAMES.has(normalizeProcessName(p.name)))
    .map(p => ({ pid: p.pid, name: p.name, ramMB: p.ramMB, window: p.window || "" }));
  return { timestamp: new Date().toISOString(), ...summarizeProcessRows(rows) };
}

async function persistState() {
  await fs.mkdir(DATA_ROOT, { recursive: true });
  const temp = STATE_FILE + ".tmp";
  await fs.writeFile(temp, JSON.stringify(state, null, 2), "utf8");
  await fs.rename(temp, STATE_FILE);
}

async function poll() {
  if (inFlight || !state.running) return;
  inFlight = true;
  try {
    const snapshot = await readProcessSnapshot();
    state.checkedAt = snapshot.timestamp;
    state.processCount = snapshot.processCount;
    state.processes = snapshot.processes;
    state.duplicates = snapshot.duplicates;
    state.lastError = "";
    state.snapshots = [...state.snapshots, snapshot].slice(-60);

    const signature = snapshot.duplicates
      .map(item => item.name + ":" + item.pids.slice().sort((a, b) => a - b).join(","))
      .sort()
      .join("|");
    if (signature && signature !== lastDuplicateSignature) {
      await logEvent("warning", "Duplicate application process detected", {
        watcher: "process-monitor",
        duplicates: snapshot.duplicates,
        checkedAt: snapshot.timestamp
      }).catch(() => {});
    }
    lastDuplicateSignature = signature;
    const persistKey = `${snapshot.processCount}|${signature}|${state.lastError}`;
    if (persistKey !== lastPersistedKey) {
      await persistState().catch(error => { state.lastError = error.message; });
      lastPersistedKey = persistKey;
    }
  } catch (error) {
    state.lastError = error?.message || String(error);
    await logEvent("error", "ULTRON process monitor check failed", {
      watcher: "process-monitor",
      error: state.lastError
    }).catch(() => {});
  } finally {
    inFlight = false;
  }
}

export async function startProcessMonitor({ intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  const interval = Math.max(15_000, Math.min(120_000, Number(intervalMs) || DEFAULT_INTERVAL_MS));
  state.intervalMs = interval;
  if (!timer) {
    state.running = true;
    timer = setInterval(() => { void poll(); }, interval);
    timer.unref?.();
  }
  await poll();
  return getProcessMonitorStatus();
}

export function stopProcessMonitor() {
  if (timer) clearInterval(timer);
  timer = null;
  state.running = false;
  return getProcessMonitorStatus();
}

export function getProcessMonitorStatus() {
  return {
    running: state.running,
    intervalMs: state.intervalMs,
    checkedAt: state.checkedAt,
    processCount: state.processCount,
    processes: state.processes.map(item => ({ ...item })),
    duplicates: state.duplicates.map(item => ({ ...item, pids: [...item.pids] })),
    lastError: state.lastError
  };
}

export async function takeProcessMonitorSnapshot() {
  const snapshot = await readProcessSnapshot();
  return { ...snapshot, monitoredAt: new Date().toISOString() };
}
