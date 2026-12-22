import { spawn, execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import { APP_ROOT, DATA_ROOT, isPidAlive } from "../../Ultrons.Memory/store/store.mjs";

export const LINUX_AGENT_EXE = process.env.ULTRON_LINUX_AGENT_EXE ||
  process.env.ULTRON_LINUX_AGENT_SCRIPT ||
  path.join(APP_ROOT, "Ultrons.Execution", "engines", "native-fast", "ultron_agent");

const INPUT_COMMANDS = new Set([
  "type_text", "key_combo", "mouse", "uia_action",
  "uia_invoke", "uia_toggle", "uia_select", "uia_expand", "uia_collapse", "uia_set_text"
]);
const FAST_TIER1_COMMANDS = new Set([
  "enable_events", "power", "dbus_native", "compositor_status", "workspaces", "workspace_switch",
  "workspace_move_window", "mpris", "inotify_status", "inotify_events",
  "file_index_search", "nervous_status", "audio_devices", "audio_volume",
  "audio_app_list", "audio_app_volume", "audio_duck", "audio_unduck",
  "volume_key", "processes", "window_tile"
]);

let child = null;
let stdoutBuffer = "";
let stderrTail = "";
let pending = null;
const pendingById = new Map();

const abortErr = (signal, msg) => (signal?.reason instanceof Error ? signal.reason : new Error(msg));
let nextReqId = 1;
let unixSocket = null;
let unixSocketPathActive = "";
let unixSocketBuffer = "";
const unixPendingById = new Map();
const nativeOsEventListeners = new Set();
let nativeEventStreamEnabled = false;
let requestQueue = Promise.resolve();
let inProcessLockOwner = null;
let activeInputInFlight = false;
let activeInputHint = "";

export function onNativeOsEvent(listener) {
  if (typeof listener !== "function") return () => {};
  nativeOsEventListeners.add(listener);
  enableNativeEventStream();
  return () => nativeOsEventListeners.delete(listener);
}

export function enableNativeEventStream() {
  nativeEventStreamEnabled = true;
  if (child && child.exitCode === null && !child.killed) {
    void sendFastOne("enable_events", { enabled: true }, 2000).catch(() => {});
  }
}

function buildReleaseArgs(hint = "") {
  const clean = String(hint || "").trim();
  return clean ? ["release-inputs", clean] : ["release-inputs"];
}

function dispatchEmergencyReleaseSync() {
  if (!activeInputInFlight) return;
  const hint = activeInputHint;
  activeInputInFlight = false;
  activeInputHint = "";
  if (!fs.existsSync(LINUX_AGENT_EXE)) return;
  try {
    execFileSync(LINUX_AGENT_EXE, buildReleaseArgs(hint), {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_DATA_DIR: DATA_ROOT },
      stdio: "ignore",
      timeout: 2000
    });
  } catch {
    // Best-effort failsafe release on exit
  }
}

function dispatchEmergencyReleaseAsync() {
  if (!activeInputInFlight) return Promise.resolve({ ok: true, skipped: true });
  const hint = activeInputHint;
  activeInputInFlight = false;
  activeInputHint = "";
  if (!fs.existsSync(LINUX_AGENT_EXE)) {
    return Promise.resolve({ ok: false, skipped: true });
  }
  return new Promise(resolve => {
    execFile(LINUX_AGENT_EXE, buildReleaseArgs(hint), {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_DATA_DIR: DATA_ROOT },
      timeout: 2000
    }, (err, stdout) => {
      try {
        resolve(JSON.parse(String(stdout || "").trim()));
      } catch {
        resolve({ ok: !err, hint, error: err?.message || "" });
      }
    });
  });
}

/**
 * Acquires the single cross-process ULTRON desktop hardware lock
 * (coordinated with ultron_agy.desktop_lock via %LOCALAPPDATA%/ULTRON/locks).
 * Non-reentrant callers waiting in-process fail fast once timeoutMs elapses.
 */
export async function withDesktopInputLock(owner = "ultron-node", fn, timeoutMs = 5000) {
  const locksDir = path.join(DATA_ROOT, "locks");
  await fsp.mkdir(locksDir, { recursive: true });
  const sentinel = path.join(locksDir, "desktop-input.active.json");
  const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 5000);
  const ownerLabel = String(owner || "ultron-node");
  let handle = null;

  while (true) {
    if (inProcessLockOwner) {
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for ULTRON desktop input lock (${ownerLabel}; held by ${inProcessLockOwner}).`);
      }
      await new Promise(r => setTimeout(r, 20));
      continue;
    }

    inProcessLockOwner = ownerLabel;
    try {
      handle = await fsp.open(sentinel, "wx");
      await handle.writeFile(JSON.stringify({
        owner: ownerLabel,
        pid: process.pid,
        host: os.hostname(),
        acquiredAt: new Date().toISOString()
      }), "utf8");
      break;
    } catch (err) {
      const opened = Boolean(handle);
      if (handle) {
        await handle.close().catch(() => {});
        handle = null;
      }
      if (opened) {
        await fsp.rm(sentinel, { force: true }).catch(() => {});
      }
      inProcessLockOwner = null;
      if (err?.code !== "EEXIST") throw err;
      try {
        const raw = await fsp.readFile(sentinel, "utf8");
        const meta = JSON.parse(raw || "{}");
        const ageMs = meta.acquiredAt ? (Date.now() - Date.parse(meta.acquiredAt)) : 0;
        if ((meta.pid && !isPidAlive(Number(meta.pid))) || ageMs > 45000) {
          await fsp.rm(sentinel, { force: true }).catch(() => {});
          continue;
        }
      } catch {
        // Contended or partial write; wait and retry
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for ULTRON desktop input lock (${ownerLabel}).`);
      }
      await new Promise(r => setTimeout(r, 25));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      if (handle) {
        await handle.close().catch(() => {});
      }
      await fsp.rm(sentinel, { force: true }).catch(() => {});
    } finally {
      inProcessLockOwner = null;
    }
  }
}

process.once("exit", () => {
  const hadInput = activeInputInFlight;
  try {
    if (child && child.exitCode === null && !child.killed) child.kill();
  } catch {}
  if (hadInput) {
    dispatchEmergencyReleaseSync();
  }
});

function resetChild(expected = child) {
  if (child !== expected) return;
  child = null;
  stdoutBuffer = "";
  stderrTail = "";
}

function drainPendingWaiters() {
  const waiters = [];
  for (const [id, entry] of pendingById.entries()) {
    pendingById.delete(id);
    clearTimeout(entry.timer);
    waiters.push(entry);
  }
  if (pending) {
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    waiters.push(current);
  }
  return waiters;
}

function rejectPending(error) {
  for (const entry of drainPendingWaiters()) {
    entry.reject(error);
  }
  activeInputInFlight = false;
  activeInputHint = "";
}

function startAgent() {
  if (child && child.exitCode === null && !child.killed) return child;
  if (!fs.existsSync(LINUX_AGENT_EXE)) {
    throw new Error("Rust native agent binary not found: " + LINUX_AGENT_EXE);
  }

  const proc = spawn(LINUX_AGENT_EXE, ["--stdio"], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      ULTRON_DATA_DIR: DATA_ROOT,
      ...(nativeEventStreamEnabled ? { ULTRON_STDIO_EVENTS: "1" } : {})
    },
    stdio: ["pipe", "pipe", "pipe"]
  });
  child = proc;
  proc.unref?.();
  proc.stdin?.unref?.();
  proc.stdout?.unref?.();
  proc.stderr?.unref?.();
  stdoutBuffer = "";
  stderrTail = "";

  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", chunk => {
    stdoutBuffer += chunk;
    if (stdoutBuffer.length > 1_000_000) {
      const err = new Error("Native agent response exceeded the 1 MB protocol limit.");
      rejectPending(err);
      proc.kill();
      resetChild(proc);
      return;
    }
    let newline;
    while ((newline = stdoutBuffer.indexOf("\n")) >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        if (pending) {
          const current = pending;
          pending = null;
          activeInputInFlight = false;
          activeInputHint = "";
          clearTimeout(current.timer);
          current.reject(new Error("Native agent returned invalid JSON: " + line.slice(0, 500)));
        }
        continue;
      }
      if (parsed && parsed.__ultron_event__ === true) {
        for (const listener of [...nativeOsEventListeners]) {
          try { listener(parsed); } catch {}
        }
        continue;
      }
      if (parsed && parsed.id !== undefined && pendingById.has(parsed.id)) {
        const entry = pendingById.get(parsed.id);
        pendingById.delete(parsed.id);
        clearTimeout(entry.timer);
        entry.cleanup?.();
        entry.resolve(parsed);
        continue;
      }
      if (!pending) continue;
      const current = pending;
      pending = null;
      activeInputInFlight = false;
      activeInputHint = "";
      clearTimeout(current.timer);
      current.cleanup?.();
      current.resolve(parsed);
    }
  });
  proc.stderr.on("data", chunk => {
    stderrTail = (stderrTail + chunk).slice(-8000);
  });
  proc.once("error", err => {
    if (child !== proc) return;
    const wrapped = new Error("Native agent process error: " + err.message);
    const waiters = drainPendingWaiters();
    resetChild(proc);
    const finish = () => {
      activeInputInFlight = false;
      activeInputHint = "";
      for (const w of waiters) w.reject(wrapped);
    };
    if (waiters.length > 0 && activeInputInFlight) {
      dispatchEmergencyReleaseAsync().finally(finish);
    } else {
      finish();
    }
  });
  proc.once("close", (code, signal) => {
    if (child !== proc) return;
    const wrapped = new Error("Native agent exited (code=" + code + ", signal=" + signal + "). " + stderrTail.slice(-2000));
    const waiters = drainPendingWaiters();
    resetChild(proc);
    const finish = () => {
      activeInputInFlight = false;
      activeInputHint = "";
      for (const w of waiters) w.reject(wrapped);
    };
    if (waiters.length > 0 && activeInputInFlight) {
      dispatchEmergencyReleaseAsync().finally(finish);
    } else {
      finish();
    }
  });
  return proc;
}

export function resolveUnixSocketPath() {
  if (process.env.ULTRON_DISABLE_UNIX_SOCKET === "1") return "";
  if (process.env.ULTRON_UNIX_SOCKET) return process.env.ULTRON_UNIX_SOCKET;
  if (process.env.ULTRON_LINUX_AGENT_EXE || process.env.ULTRON_LINUX_AGENT_SCRIPT) return "";
  const rtDir = process.env.XDG_RUNTIME_DIR || os.tmpdir();
  const dataEnv = (process.env.ULTRON_DATA_DIR || "").trim();
  const defaultData = path.join(os.homedir(), ".local", "share", "ultron");
  if (dataEnv && path.resolve(dataEnv) !== path.resolve(defaultData)) {
    const tag = crypto.createHash("sha1").update(path.resolve(dataEnv)).digest("hex").slice(0, 8);
    return path.join(rtDir, `ultron-${tag}.sock`);
  }
  return path.join(rtDir, "ultron.sock");
}

function resetUnixSocket(expected = unixSocket) {
  if (expected && unixSocket !== expected) return;
  const sock = unixSocket;
  unixSocket = null;
  unixSocketPathActive = "";
  unixSocketBuffer = "";
  if (sock) {
    try { sock.destroy(); } catch {}
  }
  for (const [id, entry] of unixPendingById.entries()) {
    unixPendingById.delete(id);
    clearTimeout(entry.timer);
    entry.reject(new Error("Unix IPC socket closed."));
  }
}

function ensureUnixSocketConnection(sockPath) {
  if (unixSocket && unixSocketPathActive === sockPath && !unixSocket.destroyed && unixSocket.writable) {
    return unixSocket;
  }
  resetUnixSocket();
  const sock = net.createConnection(sockPath);
  unixSocket = sock;
  unixSocketPathActive = sockPath;
  unixSocketBuffer = "";
  sock.unref?.();
  sock.setEncoding("utf8");
  sock.on("data", chunk => {
    unixSocketBuffer += chunk;
    let nl;
    while ((nl = unixSocketBuffer.indexOf("\n")) >= 0) {
      const line = unixSocketBuffer.slice(0, nl).trim();
      unixSocketBuffer = unixSocketBuffer.slice(nl + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && parsed.id !== undefined && unixPendingById.has(parsed.id)) {
          const entry = unixPendingById.get(parsed.id);
          unixPendingById.delete(parsed.id);
          clearTimeout(entry.timer);
          entry.cleanup?.();
          entry.resolve(parsed);
        }
      } catch {}
    }
  });
  sock.on("error", () => resetUnixSocket(sock));
  sock.on("close", () => resetUnixSocket(sock));
  return sock;
}

export async function runNativeUnixCommand(command, args = {}, { timeoutMs = 4000, sockPath = resolveUnixSocketPath(), signal = null } = {}) {
  if (signal?.aborted) throw abortErr(signal, "Unix socket native command aborted.");
  if (!sockPath || !fs.existsSync(sockPath)) {
    throw new Error("Unix socket unavailable: " + sockPath);
  }
  const sock = ensureUnixSocketConnection(sockPath);
  const id = nextReqId++;
  return await new Promise((resolve, reject) => {
    const onAbort = () => {
      if (!unixPendingById.has(id)) return;
      unixPendingById.delete(id);
      clearTimeout(timer);
      reject(abortErr(signal, "Unix socket native command aborted."));
    };
    const cleanup = () => { if (signal) signal.removeEventListener("abort", onAbort); };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      if (!unixPendingById.has(id)) return;
      unixPendingById.delete(id);
      cleanup();
      reject(new Error("Unix socket native command timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    unixPendingById.set(id, { resolve, reject, timer, cleanup });
    const payload = JSON.stringify({ id, cmd: command, ...args }) + "\n";
    sock.write(payload, "utf8", error => {
      if (!error || !unixPendingById.has(id)) return;
      unixPendingById.delete(id);
      clearTimeout(timer);
      cleanup();
      reject(error);
    });
  });
}

async function sendFastOne(command, args, timeoutMs, signal = null) {
  if (signal?.aborted) throw abortErr(signal, "Fast native agent command aborted.");
  const sockPath = resolveUnixSocketPath();
  if (sockPath && fs.existsSync(sockPath)) {
    try {
      return await runNativeUnixCommand(command, args, { timeoutMs, sockPath, signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall back cleanly to --stdio pipe if socket disappeared or refused
    }
  }
  if (signal?.aborted) throw abortErr(signal, "Fast native agent command aborted.");
  const proc = startAgent();
  const id = nextReqId++;
  return await new Promise((resolve, reject) => {
    const onAbort = () => {
      if (!pendingById.has(id)) return;
      pendingById.delete(id);
      clearTimeout(timer);
      reject(abortErr(signal, "Fast native agent command aborted."));
    };
    const cleanup = () => { if (signal) signal.removeEventListener("abort", onAbort); };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      if (!pendingById.has(id)) return;
      pendingById.delete(id);
      cleanup();
      reject(new Error("Fast native agent command timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    pendingById.set(id, { resolve, reject, timer, cleanup });
    const payload = JSON.stringify({ id, cmd: command, ...args }) + "\n";
    proc.stdin.write(payload, "utf8", error => {
      if (!error || !pendingById.has(id)) return;
      pendingById.delete(id);
      clearTimeout(timer);
      cleanup();
      reject(new Error("Could not write fast command to native agent: " + error.message));
    });
  });
}

async function sendOne(command, args, timeoutMs, signal = null) {
  if (signal?.aborted) throw abortErr(signal, "Native agent command aborted.");
  const proc = startAgent();
  if (pending) throw new Error("Native agent protocol is busy; serialized request invariant was violated.");

  activeInputInFlight = INPUT_COMMANDS.has(command) && !args?.dryRun;
  activeInputHint = activeInputInFlight
    ? (command === "key_combo" ? String(args?.combo || "") : command === "mouse" ? "MOUSE_LEFT" : "")
    : "";
  return await new Promise((resolve, reject) => {
    const onAbort = async () => {
      if (pending?.resolve !== resolve) return;
      pending = null;
      clearTimeout(timer);
      resetChild(proc);
      proc.kill();
      await dispatchEmergencyReleaseAsync();
      activeInputInFlight = false;
      activeInputHint = "";
      reject(abortErr(signal, "Native agent command aborted."));
    };
    const cleanup = () => { if (signal) signal.removeEventListener("abort", onAbort); };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(async () => {
      if (pending?.resolve !== resolve) return;
      pending = null;
      cleanup();
      resetChild(proc);
      proc.kill();
      await dispatchEmergencyReleaseAsync();
      activeInputInFlight = false;
      activeInputHint = "";
      reject(new Error("Native agent command timed out after " + timeoutMs + " ms."));
    }, timeoutMs);

    pending = { resolve, reject, timer, cleanup };
    const payload = JSON.stringify({ cmd: command, ...args }) + "\n";
    proc.stdin.write(payload, "utf8", error => {
      if (!error || pending?.resolve !== resolve) return;
      pending = null;
      clearTimeout(timer);
      cleanup();
      resetChild(proc);
      proc.kill();
      dispatchEmergencyReleaseAsync().finally(() => {
        activeInputInFlight = false;
        activeInputHint = "";
        reject(new Error("Could not write to native agent: " + error.message));
      });
    });
  });
}

/**
 * Runs one validated native command through a single supervised --stdio process.
 * Calls are serialized so multiple agents can never race the desktop input channel.
 */
export function runNativeAgentCommand(command, args = {}, options = {}) {
  if (typeof command !== "string" || !command) throw new TypeError("Native command is required.");
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new TypeError("Native command arguments must be an object.");
  const signal = options.signal || null;
  if (signal?.aborted) return Promise.reject(abortErr(signal, "Native agent command aborted."));
  const timeoutMs = Math.max(500, Math.min(Number(options.timeoutMs) || 10000, 30000));
  const norm = command.trim().toLowerCase().replace(/-/g, "_");
  if (FAST_TIER1_COMMANDS.has(norm) && process.env.ULTRON_FAST_LANE !== "0" && options.serialized !== true) {
    return sendFastOne(command, args, timeoutMs, signal);
  }
  const run = () => sendOne(command, args, timeoutMs, signal);
  const result = requestQueue.then(run, run);
  requestQueue = result.catch(() => {});
  return result;
}

let cachedOsSnapshot = null;
let cachedOsSnapshotAt = 0;
let snapshotRefreshPromise = null;

export function invalidateOsSnapshotCache() {
  cachedOsSnapshotAt = 0;
}

/** Read a bounded foreground-window + RAM + battery snapshot over the already-running native pipe. */
export async function getNativeOsSnapshot({ windowLimit = 5, timeoutMs = 3500 } = {}) {
  const result = await runNativeAgentCommand("context", {
    windowLimit: Math.max(1, Math.min(8, Math.round(Number(windowLimit) || 5)))
  }, { timeoutMs });
  if (!result?.ok || !result.metrics || !Array.isArray(result.windows)) {
    throw new Error(result?.error || "Native OS context snapshot was incomplete.");
  }
  const snap = {
    ok: true,
    capturedAt: new Date().toISOString(),
    metrics: result.metrics,
    windows: result.windows.slice(0, 8)
  };
  cachedOsSnapshot = snap;
  cachedOsSnapshotAt = Date.now();
  return snap;
}

/**
 * Zero-wait 5-second TTL OS snapshot cache with non-blocking async background refresh
 * so chat/command turns never stall waiting on desktop enumeration.
 */
export async function getCachedNativeOsSnapshot({ windowLimit = 5, timeoutMs = 3500, maxAgeMs = 5000, waitIfColdMs = 350 } = {}) {
  const age = Date.now() - cachedOsSnapshotAt;
  if (cachedOsSnapshot && age < maxAgeMs) {
    return { ...cachedOsSnapshot, cached: true, ageMs: age };
  }
  if (!snapshotRefreshPromise) {
    snapshotRefreshPromise = getNativeOsSnapshot({ windowLimit, timeoutMs })
      .catch(() => null)
      .finally(() => { snapshotRefreshPromise = null; });
  }
  if (cachedOsSnapshot) {
    return { ...cachedOsSnapshot, cached: true, staleRefreshing: true, ageMs: age };
  }
  const waited = await Promise.race([
    snapshotRefreshPromise,
    new Promise(resolve => setTimeout(() => resolve(null), Math.max(20, Number(waitIfColdMs) || 350)))
  ]);
  return waited || cachedOsSnapshot || null;
}

/** List processes using the persistent native process enumerator (RAM-sorted). */
export async function getNativeProcessSnapshot({ query = "", limit = 25 } = {}) {
  const result = await runNativeAgentCommand("processes", {
    query: String(query || "").slice(0, 120),
    limit: Math.max(1, Math.min(100, Math.round(Number(limit) || 25)))
  }, { timeoutMs: 5000 });
  if (!result?.ok || !Array.isArray(result.processes)) {
    throw new Error(result?.error || "Native process inventory was incomplete.");
  }
  return result;
}

/** Probe Wayland compositor, AT-SPI2, PipeWire, and xdg-desktop-portal capabilities. */
export async function getWaylandPortalStatus({ timeoutMs = 4000 } = {}) {
  return await runNativeAgentCommand("portal_status", {}, { timeoutMs });
}

/** Poll bounded AT-SPI2 window/object lifecycle events without continuous mic/screen recording. */
export async function pollDesktopEvents({ durationMs = 350, maxEvents = 40, eventTypes, app = "", dryRun = false, timeoutMs } = {}) {
  const boundedMs = Math.max(50, Math.min(Number(durationMs) || 350, 3000));
  const boundedMax = Math.max(1, Math.min(Number(maxEvents) || 40, 100));
  const payload = {
    durationMs: boundedMs,
    maxEvents: boundedMax,
    dryRun: Boolean(dryRun),
    ...(app ? { app: String(app).slice(0, 120) } : {}),
    ...(Array.isArray(eventTypes) ? { eventTypes: eventTypes.map(String) } : {})
  };
  return await runNativeAgentCommand("desktop_events", payload, {
    timeoutMs: Math.max(2000, Number(timeoutMs) || boundedMs + 3000)
  });
}

export async function releaseNativeInputs(options = {}) {
  return await runNativeAgentCommand("release_all", {
    trackedOnly: Boolean(options.trackedOnly),
    ...(options.target ? { target: String(options.target) } : {})
  }, { timeoutMs: 4000 });
}

export async function shutdownNativeAgent() {
  invalidateOsSnapshotCache();
  cachedOsSnapshot = null;
  resetUnixSocket();
  const proc = child;
  if (!proc) return { stopped: true, wasRunning: false };
  resetChild(proc);
  await new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    proc.ref?.();
    proc.once("close", finish);
    try { proc.stdin.end(); } catch { proc.kill(); }
    const timer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill();
      finish();
    }, 1200);
  });
  return { stopped: true, wasRunning: true };
}

export function getDesktopActorStatus() {
  const sentinel = path.join(DATA_ROOT, "locks", "desktop-input.active.json");
  let lockMeta = null;
  if (fs.existsSync(sentinel)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(sentinel, "utf8") || "{}");
      const pid = Number(parsed?.pid || 0);
      const alive = pid ? isPidAlive(pid) : false;
      const ageMs = parsed?.acquiredAt ? (Date.now() - Date.parse(parsed.acquiredAt)) : 0;
      if (alive && ageMs <= 45000) {
        lockMeta = { owner: String(parsed.owner || "external"), pid, alive, acquiredAt: parsed.acquiredAt || "" };
      }
    } catch {}
  }
  const activeActor = inProcessLockOwner || lockMeta?.owner || "";
  return {
    serializedSingleActor: true,
    busy: Boolean(inProcessLockOwner || lockMeta),
    actor: activeActor || "idle",
    pid: inProcessLockOwner ? process.pid : (lockMeta?.pid || 0),
    acquiredAt: lockMeta?.acquiredAt || "",
    sentinelPath: sentinel
  };
}

export function getNativeAgentStatus() {
  return {
    executable: LINUX_AGENT_EXE,
    executableExists: fs.existsSync(LINUX_AGENT_EXE),
    processRunning: Boolean(child && child.exitCode === null && !child.killed),
    unixSocketPath: resolveUnixSocketPath(),
    unixSocketConnected: Boolean(unixSocket && !unixSocket.destroyed),
    queuedOrRunning: Boolean(pending || pendingById.size > 0 || unixPendingById.size > 0),
    nativeEventStreamEnabled,
    fastLanePending: pendingById.size,
    desktopActor: getDesktopActorStatus()
  };
}
