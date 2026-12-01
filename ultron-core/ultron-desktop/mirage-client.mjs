import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { APP_ROOT } from "../ultron-memory/store.mjs";
import { runNativeAgentCommand } from "./native-client.mjs";

const WORKER = path.join(APP_ROOT, "ultron-engines", "ultron-vision", "mirage_worker.py");
const PYTHON = process.env.ULTRON_PYTHON || path.join(APP_ROOT, ".venv", "Scripts", "python.exe");

function runWorker(args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(PYTHON)) return reject(new Error("ULTRON Python environment not found: " + PYTHON));
    const child = spawn(PYTHON, [WORKER, ...args], { cwd: APP_ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Mirage worker timed out.")); }, timeoutMs);
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout = (stdout + chunk).slice(-2_000_000); });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-8000); });
    child.once("error", err => { clearTimeout(timer); reject(err); });
    child.once("close", code => {
      clearTimeout(timer);
      let parsed;
      try { parsed = JSON.parse(stdout.trim()); }
      catch { return reject(new Error("Mirage worker returned invalid JSON. " + stderr.slice(-1000))); }
      if (code !== 0 || !parsed.ok) return reject(new Error(parsed.detail || parsed.error || "Mirage inference failed."));
      resolve(parsed);
    });
  });
}

export async function analyzeDesktopWithMirage(options = {}) {
  const outputPath = path.resolve(options.outputPath || path.join(APP_ROOT, "ultron-storage", "vision", "latest-screen.bmp"));
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const captureTimeout = Math.max(150, Math.min(Number(options.captureTimeoutMs) || 1500, 5000));
  const explicitHwnd = Number(options.hwnd) > 0 ? Number(options.hwnd) : 0;

  let capture = await runNativeAgentCommand("screen_grab", {
    ...(explicitHwnd ? { hwnd: explicitHwnd } : {}),
    output: outputPath,
    timeoutMs: captureTimeout
  }, { timeoutMs: 10000 });

  // DXGI Desktop Duplication can return an all-black frame (contentVerified=false) when dirtyRects=0.
  // Automatically fall back to PrintWindow on the active foreground HWND before invoking Mirage.
  if (capture?.contentVerified === false && !explicitHwnd) {
    const metrics = await runNativeAgentCommand("metrics", {}, { timeoutMs: 4000 }).catch(() => null);
    const fgHwnd = Number(metrics?.foregroundHwnd || 0);
    if (fgHwnd > 0) {
      const winCapture = await runNativeAgentCommand("screen_grab", {
        hwnd: fgHwnd,
        output: outputPath,
        timeoutMs: captureTimeout
      }, { timeoutMs: 10000 }).catch(() => null);
      if (winCapture?.ok && winCapture.contentVerified) {
        capture = { ...winCapture, fallbackFromBlankDesktopCapture: true };
      }
    }
  }

  if (!capture?.ok || !fs.existsSync(outputPath)) {
    return { ok: false, stage: "capture", error: capture?.error || "screen_capture_unavailable", capture };
  }
  if (capture.contentVerified === false) {
    return { ok: false, stage: "capture_blank_frame", error: "Captured screen frame had no verified visual content (blank/black frame).", capture };
  }
  const result = await runWorker([
    "--image", outputPath,
    "--max-objects", String(Math.max(1, Math.min(Number(options.maxObjects) || 24, 64)))
  ], options.timeoutMs || 45000);
  return { ...result, capture, imagePath: outputPath };
}

export function getMirageStatus() {
  return {
    workerExists: fs.existsSync(WORKER),
    pythonExists: fs.existsSync(PYTHON),
    package: "cactus-compute",
    model: "Cactus-Compute/mirage",
    role: "object_detection_only",
    allowedOutput: ["objects"],
    textRecognition: false,
    lazyLoad: true
  };
}

