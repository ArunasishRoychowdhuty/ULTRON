import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, DATA_ROOT } from "../ultron-memory/store.mjs";
import { runNativeAgentCommand } from "./native-client.mjs";

const VISION_SCRIPT = path.join(APP_ROOT, "ultron-engines", "ultron-vision", "game_vision.py");
const PYTHON_EXE = process.env.ULTRON_PYTHON || path.join(APP_ROOT, ".venv", "Scripts", "python.exe");

let worker = null;
let stdoutBuf = "";
let stderrTail = "";
let pending = null;
let queue = Promise.resolve();

function resetWorker(expected = worker) {
  if (worker !== expected) return;
  worker = null;
  stdoutBuf = "";
  stderrTail = "";
}

function rejectPending(err) {
  if (!pending) return;
  const cur = pending;
  pending = null;
  clearTimeout(cur.timer);
  cur.reject(err);
}

process.once("exit", () => {
  try {
    if (worker && worker.exitCode === null && !worker.killed) worker.kill();
  } catch {}
});

function ensureWorker() {
  if (worker && worker.exitCode === null && !worker.killed) return worker;
  if (!fs.existsSync(PYTHON_EXE)) throw new Error("ULTRON Python executable not found: " + PYTHON_EXE);
  if (!fs.existsSync(VISION_SCRIPT)) throw new Error("Game vision script not found: " + VISION_SCRIPT);

  const proc = spawn(PYTHON_EXE, [VISION_SCRIPT, "--stdio"], {
    cwd: APP_ROOT,
    env: { ...process.env, PYTHONUTF8: "1" },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  worker = proc;
  stdoutBuf = "";
  stderrTail = "";

  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", chunk => {
    stdoutBuf += chunk;
    if (stdoutBuf.length > 2_000_000) {
      rejectPending(new Error("Game vision worker output exceeded 2 MB limit."));
      proc.kill();
      resetWorker(proc);
      return;
    }
    let nl;
    while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line || !pending) continue;
      const cur = pending;
      pending = null;
      clearTimeout(cur.timer);
      try {
        cur.resolve(JSON.parse(line));
      } catch {
        cur.reject(new Error("Game vision worker returned invalid JSON: " + line.slice(0, 300)));
      }
    }
  });
  proc.stderr.on("data", chunk => {
    stderrTail = (stderrTail + chunk).slice(-4000);
  });
  proc.once("error", err => {
    rejectPending(new Error("Game vision worker error: " + err.message));
    resetWorker(proc);
  });
  proc.once("close", code => {
    rejectPending(new Error("Game vision worker exited (code=" + code + "). " + stderrTail.slice(-800)));
    resetWorker(proc);
  });
  return proc;
}

function sendVisionCommand(payload, timeoutMs = 8000) {
  const run = () => new Promise((resolve, reject) => {
    const proc = ensureWorker();
    if (pending) return reject(new Error("Game vision worker protocol busy."));
    const timer = setTimeout(() => {
      if (pending?.resolve !== resolve) return;
      pending = null;
      proc.kill();
      resetWorker(proc);
      reject(new Error("Game vision command timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    pending = { resolve, reject, timer };
    proc.stdin.write(JSON.stringify(payload) + "\n", "utf8", err => {
      if (!err || pending?.resolve !== resolve) return;
      pending = null;
      clearTimeout(timer);
      proc.kill();
      resetWorker(proc);
      reject(new Error("Could not write to game vision worker: " + err.message));
    });
  });
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

export async function analyzeGameFrame({ imagePath, resetTracker = false, timeoutMs = 8000 } = {}) {
  const resolved = path.resolve(String(imagePath || ""));
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: false, stage: "input", error: "image_not_found", imagePath: resolved };
  }
  return await sendVisionCommand({ cmd: "analyze", imagePath: resolved, resetTracker: Boolean(resetTracker) }, timeoutMs);
}

export async function resetGameVisionTracker() {
  if (!worker || worker.exitCode !== null || worker.killed) return { ok: true, reset: true };
  return await sendVisionCommand({ cmd: "reset" }, 3000);
}

export async function analyzeGameWindow({ hwnd = 0, outputPath = "", resetTracker = false, captureTimeoutMs = 200 } = {}) {
  const scratchPath = path.resolve(outputPath || path.join(DATA_ROOT, "vision", "game-live-frame.bmp"));
  fs.mkdirSync(path.dirname(scratchPath), { recursive: true });
  const targetHwnd = Number(hwnd) || 0;
  const capture = await runNativeAgentCommand("screen_grab", {
    ...(targetHwnd > 0 ? { hwnd: targetHwnd } : {}),
    output: scratchPath,
    timeoutMs: Math.max(80, Math.min(Number(captureTimeoutMs) || 200, 2000))
  }, { timeoutMs: 8000 });

  if (!capture?.ok || !fs.existsSync(scratchPath)) {
    return { ok: false, stage: "capture", error: capture?.error || "screen_capture_unavailable", capture };
  }
  if (capture.contentVerified === false) {
    return { ok: false, stage: "capture_blank_frame", error: "Captured game frame is blank/black.", capture };
  }
  const vision = await analyzeGameFrame({ imagePath: scratchPath, resetTracker });
  return { ...vision, capture };
}

export async function shutdownGameVisionWorker() {
  const proc = worker;
  if (!proc) return { stopped: true, wasRunning: false };
  resetWorker(proc);
  await new Promise(resolve => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    proc.once("close", done);
    try { proc.stdin.end(); } catch { proc.kill(); }
    const timer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill();
      done();
    }, 1000);
    timer.unref?.();
  });
  return { stopped: true, wasRunning: true };
}

export function getGameVisionStatus() {
  return {
    scriptExists: fs.existsSync(VISION_SCRIPT),
    pythonExists: fs.existsSync(PYTHON_EXE),
    workerRunning: Boolean(worker && worker.exitCode === null && !worker.killed)
  };
}
