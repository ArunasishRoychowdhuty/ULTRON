import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { APP_ROOT } from "../memory/store.mjs";
import { runNativeAgentCommand } from "./native-client.mjs";

const WORKER = path.join(APP_ROOT, "engines", "vision", "mirage_worker.py");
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
  const outputPath = path.resolve(options.outputPath || path.join(APP_ROOT, "storage", "vision", "latest-screen.png"));
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const capture = await runNativeAgentCommand("screen_grab", {
    output: outputPath,
    timeoutMs: Math.max(150, Math.min(Number(options.captureTimeoutMs) || 1500, 5000))
  }, { timeoutMs: 10000 });
  if (!capture?.ok || !fs.existsSync(outputPath)) {
    return { ok: false, stage: "capture", error: capture?.error || "screen_capture_unavailable", capture };
  }
  const result = await runWorker([
    "--image", outputPath,
    "--sections", options.sections || "objects,text"
  ], options.timeoutMs || 45000);
  return { ...result, capture, imagePath: outputPath };
}

export function getMirageStatus() {
  return {
    workerExists: fs.existsSync(WORKER),
    pythonExists: fs.existsSync(PYTHON),
    package: "cactus-compute",
    model: "Cactus-Compute/mirage",
    lazyLoad: true
  };
}

