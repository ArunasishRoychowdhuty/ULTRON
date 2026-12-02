import { spawn, execFile, execFileSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import { APP_ROOT, DATA_ROOT } from "../ultron-memory/store.mjs";

export const WIN_AGENT_EXE = process.env.ULTRON_WIN_AGENT_EXE ||
  path.join(APP_ROOT, "ultron-engines", "ultron-windows-native", "build", "ultron_win_agent.exe");

const INPUT_COMMANDS = new Set(["type_text", "key_combo", "mouse", "uia_action"]);

let child = null;
let stdoutBuffer = "";
let stderrTail = "";
let pending = null;
let requestQueue = Promise.resolve();
let inProcessLockOwner = null;
let activeInputInFlight = false;
let activeInputHint = "";

function buildReleaseArgs(hint = "") {
  const clean = String(hint || "").trim();
  return clean ? ["release-inputs", clean] : ["release-inputs"];
}

function dispatchEmergencyReleaseSync() {
  if (!activeInputInFlight) return;
  const hint = activeInputHint;
  activeInputInFlight = false;
  activeInputHint = "";
  if (process.platform !== "win32" || !fs.existsSync(WIN_AGENT_EXE)) return;
  try {
    execFileSync(WIN_AGENT_EXE, buildReleaseArgs(hint), {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_DATA_DIR: DATA_ROOT },
      windowsHide: true,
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
  if (process.platform !== "win32" || !fs.existsSync(WIN_AGENT_EXE)) {
    return Promise.resolve({ ok: false, skipped: true });
  }
  return new Promise(resolve => {
    execFile(WIN_AGENT_EXE, buildReleaseArgs(hint), {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_DATA_DIR: DATA_ROOT },
      windowsHide: true,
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

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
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

function rejectPending(error) {
  if (!pending) return;
  const current = pending;
  pending = null;
  activeInputInFlight = false;
  activeInputHint = "";
  clearTimeout(current.timer);
  current.reject(error);
}

function startAgent() {
  if (child && child.exitCode === null && !child.killed) return child;
  if (!fs.existsSync(WIN_AGENT_EXE)) {
    throw new Error("Native Windows agent executable not found: " + WIN_AGENT_EXE);
  }

  const proc = spawn(WIN_AGENT_EXE, ["--stdio"], {
    cwd: APP_ROOT,
    env: { ...process.env, ULTRON_DATA_DIR: DATA_ROOT },
    windowsHide: true,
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
      if (!line || !pending) continue;
      const current = pending;
      pending = null;
      activeInputInFlight = false;
      activeInputHint = "";
      clearTimeout(current.timer);
      try {
        current.resolve(JSON.parse(line));
      } catch {
        current.reject(new Error("Native agent returned invalid JSON: " + line.slice(0, 500)));
      }
    }
  });
  proc.stderr.on("data", chunk => {
    stderrTail = (stderrTail + chunk).slice(-8000);
  });
  proc.once("error", err => {
    const current = pending;
    pending = null;
    if (current) clearTimeout(current.timer);
    dispatchEmergencyReleaseAsync().finally(() => {
      activeInputInFlight = false;
      activeInputHint = "";
      if (current) current.reject(new Error("Native agent process error: " + err.message));
      resetChild(proc);
    });
  });
  proc.once("close", (code, signal) => {
    const current = pending;
    pending = null;
    if (current) clearTimeout(current.timer);
    const finishClose = () => {
      activeInputInFlight = false;
      activeInputHint = "";
      if (current) {
        current.reject(new Error("Native agent exited (code=" + code + ", signal=" + signal + "). " + stderrTail.slice(-2000)));
      }
      resetChild(proc);
    };
    if (current) {
      dispatchEmergencyReleaseAsync().finally(finishClose);
    } else {
      finishClose();
    }
  });
  return proc;
}

async function sendOne(command, args, timeoutMs) {
  const proc = startAgent();
  if (pending) throw new Error("Native agent protocol is busy; serialized request invariant was violated.");

  activeInputInFlight = INPUT_COMMANDS.has(command) && !args?.dryRun;
  activeInputHint = activeInputInFlight
    ? (command === "key_combo" ? String(args?.combo || "") : command === "mouse" ? "MOUSE_LEFT" : "")
    : "";
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(async () => {
      if (pending?.resolve !== resolve) return;
      pending = null;
      proc.kill();
      resetChild(proc);
      await dispatchEmergencyReleaseAsync();
      reject(new Error("Native agent command timed out after " + timeoutMs + " ms."));
    }, timeoutMs);

    pending = { resolve, reject, timer };
    const payload = JSON.stringify({ cmd: command, ...args }) + "\n";
    proc.stdin.write(payload, "utf8", error => {
      if (!error || pending?.resolve !== resolve) return;
      pending = null;
      clearTimeout(timer);
      proc.kill();
      resetChild(proc);
      dispatchEmergencyReleaseAsync().finally(() => {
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
  const timeoutMs = Math.max(500, Math.min(Number(options.timeoutMs) || 10000, 30000));
  const run = () => sendOne(command, args, timeoutMs);
  const result = requestQueue.then(run, run);
  requestQueue = result.catch(() => {});
  return result;
}

/** Read a bounded foreground-window + RAM + battery snapshot over the already-running native pipe. */
export async function getNativeOsSnapshot({ windowLimit = 5, timeoutMs = 3500 } = {}) {
  const result = await runNativeAgentCommand("context", {
    windowLimit: Math.max(1, Math.min(8, Math.round(Number(windowLimit) || 5)))
  }, { timeoutMs });
  if (!result?.ok || !result.metrics || !Array.isArray(result.windows)) {
    throw new Error(result?.error || "Native OS context snapshot was incomplete.");
  }
  return {
    ok: true,
    capturedAt: new Date().toISOString(),
    metrics: result.metrics,
    windows: result.windows.slice(0, 8)
  };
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

export async function releaseNativeInputs(options = {}) {
  return await runNativeAgentCommand("release_all", {
    trackedOnly: Boolean(options.trackedOnly),
    ...(options.target ? { target: String(options.target) } : {})
  }, { timeoutMs: 4000 });
}

export async function shutdownNativeAgent() {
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

export function getNativeAgentStatus() {
  return {
    executable: WIN_AGENT_EXE,
    executableExists: fs.existsSync(WIN_AGENT_EXE),
    processRunning: Boolean(child && child.exitCode === null && !child.killed),
    queuedOrRunning: Boolean(pending)
  };
}
