import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_ROOT, logEvent } from "../ultron-memory/store.mjs";

const DEFAULT_INTERVAL_MS = 15_000;
const STATE_FILE = path.join(DATA_ROOT, "process-monitor.json");
const WATCHED_NAMES = new Set([
  "openttd",
  "photoshop",
  "creativecloud",
  "ccxprocess",
  "adobedesktopservice",
  "adobeipcbroker",
  "adobegcclient"
]);

let timer = null;
let inFlight = false;
let lastDuplicateSignature = "";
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

function readProcessSnapshot(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") return resolve([]);
    const script = [
      "$rows = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(OpenTTD|Photoshop|CreativeCloud|Creative Cloud|CCXProcess|AdobeDesktopService|Adobe Desktop Service|AdobeIPCBroker|AdobeGCClient)$' } |",
      "Select-Object @{n='pid';e={$_.Id}}, @{n='name';e={$_.ProcessName}}, @{n='ramMB';e={[math]::Round($_.WorkingSet64/1MB,1)}}, @{n='window';e={$_.MainWindowTitle}});",
      "@{timestamp=(Get-Date).ToUniversalTime().ToString('o');processes=$rows} | ConvertTo-Json -Depth 4 -Compress"
    ].join(" ");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(value);
    };
    const timeout = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error("Process monitor snapshot timed out."));
    }, timeoutMs);
    timeout.unref?.();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", error => finish(error));
    child.once("close", code => {
      if (code !== 0) return finish(new Error(stderr.trim() || "PowerShell process snapshot failed."));
      try {
        const payload = JSON.parse(stdout.trim() || "{}");
        finish(null, {
          timestamp: String(payload.timestamp || new Date().toISOString()),
          ...summarizeProcessRows(payload.processes || [])
        });
      } catch {
        finish(new Error("Process monitor received invalid JSON."));
      }
    });
  });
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
    await persistState().catch(error => { state.lastError = error.message; });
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
