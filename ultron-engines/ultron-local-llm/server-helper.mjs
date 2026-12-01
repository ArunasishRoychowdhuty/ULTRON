/**
 * ultron-engines/ultron-local-llm/server-helper.mjs
 * Portable llama.cpp (llama-server) lifecycle helper for ULTRON.
 * Tuned for 8 GB RAM Windows laptops (e.g., Ryzen 5 5500U + integrated Radeon).
 *
 * Memory budget on 8 GB (7.33 GB usable):
 *   - Reserve ~2.5 GB for Windows + ULTRON Node/Python processes.
 *   - Leave ~4.5 GB max for quantized GGUF weights + KV cache.
 *   - Use `--load-mode mmap` (avoid `mlock` paging stalls/OOM), `--ctx-size 4096`
 *     (or 2048 under memory pressure), `--batch-size 512`, `--ubatch-size 256`,
 *     `--n-gpu-layers 0` by default (Radeon iGPU shares system RAM), `--flash-attn auto`,
 *     `-cb` (continuous batching), and `--jinja` (OpenAI tool-call chat templates).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { DISCOVERY_PORTS, findLlamaServerExe, probeOpenAIBase } from "./probe.mjs";

export const RECOMMENDED_8GB_MODELS = [
  {
    id: "qwen2.5:1.5b",
    ggufHint: "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 1120,
    contextSize: 4096,
    notes: "Fastest tool-calling & chat on 8 GB RAM; leaves >2 GB free headroom."
  },
  {
    id: "qwen2.5:3b",
    ggufHint: "Qwen2.5-3B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 1930,
    contextSize: 4096,
    notes: "Strong JSON / tool-calling quality within 8 GB RAM budget."
  },
  {
    id: "llama3.2:3b",
    ggufHint: "Llama-3.2-3B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 2020,
    contextSize: 4096,
    notes: "Balanced general reasoning for 8 GB RAM laptops."
  },
  {
    id: "smollm2:1.7b",
    ggufHint: "SmolLM2-1.7B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 1060,
    contextSize: 4096,
    notes: "Ultra-lightweight fallback when multiple desktop apps are open."
  }
];

/**
 * Compute conservative llama-server configuration tailored to the host's RAM and CPU.
 * @param {object} [overrides]
 * @returns {object}
 */
export function get8GBRamProfile(overrides = {}) {
  const totalGB = os.totalmem() / 1024 ** 3;
  const freeGB = os.freemem() / 1024 ** 3;
  const cores = Math.max(2, os.cpus().length || 4);
  const lowMemory = totalGB <= 9 || freeGB < 2.5;

  const defaults = {
    host: "127.0.0.1",
    port: 8080,
    contextSize: freeGB < 2.0 ? 2048 : 4096,
    threads: Math.max(2, Math.min(4, Math.floor(cores / 2) || 4)),
    threadsBatch: Math.max(2, Math.min(6, cores - 2)),
    batchSize: lowMemory ? 512 : 1024,
    ubatchSize: lowMemory ? 256 : 512,
    nGpuLayers: 0,
    flashAttn: "auto",
    loadMode: "mmap",
    // llama.cpp lazy mode reads eligible large tensors on demand; it is not full layer paging.
    lazyMode: "on",
    contBatching: true,
    jinja: true,
    allowLargeModel: false,
    maxModelSizeMB: Math.round(Math.max(1200, Math.min(3200, totalGB * 1024 * 0.42))),
    hardware: {
      totalGB: +totalGB.toFixed(2),
      freeGB: +freeGB.toFixed(2),
      logicalCores: cores,
      constrained8GB: totalGB <= 9
    },
    recommendedModels: RECOMMENDED_8GB_MODELS
  };

  return { ...defaults, ...overrides };
}

function isLoopbackHost(host) {
  const h = String(host || "").trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

/**
 * Build validated CLI arguments for llama-server.exe (llama.cpp b12843+ compatible).
 * @param {string} modelPath
 * @param {object} [options]
 * @returns {string[]}
 */
export function buildLlamaServerArgs(modelPath, options = {}) {
  if (!modelPath || typeof modelPath !== "string" || !modelPath.trim()) {
    throw new Error("modelPath is required to launch llama-server.");
  }
  const o = get8GBRamProfile(options);
  if (!o.allowNonLoopback && !isLoopbackHost(o.host)) {
    throw new Error("Refusing to bind local LLM server to non-loopback host: " + o.host);
  }
  const port = Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid port for llama-server: " + o.port);
  }

  const flashMode = ["on", "off", "auto"].includes(String(o.flashAttn)) ? String(o.flashAttn) : "auto";
  const loadMode = ["auto", "mmap", "mlock", "mmap+mlock", "isolate"].includes(String(o.loadMode))
    ? String(o.loadMode)
    : "mmap";
  const lazyMode = ["on", "auto", "off"].includes(String(o.lazyMode)) ? String(o.lazyMode) : "on";
  if (lazyMode === "on" && !["mmap", "auto"].includes(loadMode)) {
    throw new Error("llama.cpp lazy mode requires mmap loading; choose loadMode=mmap or auto.");
  }

  const args = [
    "--model", path.resolve(modelPath),
    "--host", o.host,
    "--port", String(port),
    "--ctx-size", String(Math.max(512, Number(o.contextSize) || 4096)),
    "--threads", String(Math.max(1, Number(o.threads) || 4)),
    "--threads-batch", String(Math.max(1, Number(o.threadsBatch) || 4)),
    "--batch-size", String(Math.max(64, Number(o.batchSize) || 512)),
    "--ubatch-size", String(Math.max(32, Number(o.ubatchSize) || 256)),
    "--n-gpu-layers", String(Math.max(0, Number(o.nGpuLayers) || 0)),
    "--flash-attn", flashMode,
    "--load-mode", loadMode,
    "--lazy-mode", lazyMode,
    "--cache-type-k", "q4_0",
    "--cache-type-v", "q4_0"
  ];

  if (o.contBatching !== false) args.push("-cb");
  if (o.jinja !== false) args.push("--jinja");
  if (o.alias) args.push("--alias", String(o.alias));
  return args;
}

function killProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore"
    });
    killer.on("error", () => {
      try { child.kill(); } catch { /* ignore */ }
    });
  } else {
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
  }
}

export class LlamaServerProcess extends EventEmitter {
  /**
   * @param {string} modelPath - Path to a local .gguf file
   * @param {object} [options]
   */
  constructor(modelPath, options = {}) {
    super();
    this.modelPath = modelPath ? path.resolve(modelPath) : "";
    this.options = get8GBRamProfile(options);
    this._child = null;
    this._state = "stopped";
    this._readyPromise = null;
    this._killTimer = null;
  }

  get state() {
    return this._state;
  }

  get apiBase() {
    return `http://${this.options.host}:${this.options.port}/v1`;
  }

  async start(timeoutMs = 45000) {
    if (this._state === "ready") return { ok: true, apiBase: this.apiBase };
    if (this._state === "starting" && this._readyPromise) return this._readyPromise;

    const exe = this.options.exePath || findLlamaServerExe();
    if (!exe || !fs.existsSync(exe)) {
      this._state = "error";
      return {
        ok: false,
        apiBase: this.apiBase,
        error: "llama-server.exe not found. Install via: winget install --id ggml.llamacpp --scope user --accept-source-agreements"
      };
    }

    if (!this.modelPath || !fs.existsSync(this.modelPath)) {
      this._state = "error";
      return {
        ok: false,
        apiBase: this.apiBase,
        error: "GGUF model file not found: " + (this.modelPath || "(empty)")
      };
    }

    const stat = fs.statSync(this.modelPath);
    if (!stat.isFile() || stat.size === 0) {
      this._state = "error";
      return { ok: false, apiBase: this.apiBase, error: "Invalid GGUF model file: " + this.modelPath };
    }

    const sizeMB = stat.size / (1024 * 1024);
    if (!this.options.allowLargeModel && sizeMB > this.options.maxModelSizeMB) {
      this._state = "error";
      return {
        ok: false,
        apiBase: this.apiBase,
        error: `Model (${Math.round(sizeMB)} MB) exceeds safe 8 GB RAM budget (${this.options.maxModelSizeMB} MB). Pass allowLargeModel: true to override.`
      };
    }

    this._state = "starting";
    this._readyPromise = this._launch(exe, timeoutMs);
    return this._readyPromise;
  }

  async _launch(exe, timeoutMs) {
    let args;
    try {
      args = buildLlamaServerArgs(this.modelPath, this.options);
    } catch (err) {
      this._state = "error";
      return { ok: false, apiBase: this.apiBase, error: err.message };
    }

    this._child = spawn(exe, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stderr = "";
    const appendLog = chunk => {
      const text = chunk.toString();
      stderr = (stderr + text).slice(-4000);
      this.emit("log", text);
    };
    this._child.stdout.on("data", appendLog);
    this._child.stderr.on("data", appendLog);
    this._child.on("error", err => {
      this._state = "error";
      this._lastError = err.message;
      if (this.listenerCount("error") > 0) this.emit("error", err);
    });
    this._child.on("close", code => {
      if (this._killTimer) {
        clearTimeout(this._killTimer);
        this._killTimer = null;
      }
      this._state = "stopped";
      this._child = null;
      this.emit("exit", code);
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 500));
      if (this._state === "stopped" || this._state === "error") {
        return {
          ok: false,
          apiBase: this.apiBase,
          error: this._lastError || "llama-server exited prematurely: " + (stderr.slice(-500) || "no output")
        };
      }
      const probe = await probeOpenAIBase(this.apiBase, { timeoutMs: 1200 });
      if (this._state === "stopped" || this._state === "error") {
        return {
          ok: false,
          apiBase: this.apiBase,
          error: this._lastError || "llama-server stopped during startup."
        };
      }
      if (probe.ok) {
        this._state = "ready";
        this.emit("ready", { apiBase: this.apiBase, models: probe.models });
        return { ok: true, apiBase: this.apiBase, models: probe.models };
      }
    }

    this.stop();
    return {
      ok: false,
      apiBase: this.apiBase,
      error: "llama-server did not become ready within " + timeoutMs + " ms"
    };
  }

  stop() {
    const child = this._child;
    if (!child) {
      this._state = "stopped";
      return;
    }
    this._state = "stopped";
    if (child.exitCode !== null || child.signalCode !== null) {
      if (this._killTimer) {
        clearTimeout(this._killTimer);
        this._killTimer = null;
      }
      return;
    }
    try {
      child.kill("SIGTERM");
    } catch { /* ignore */ }
    if (this._killTimer) clearTimeout(this._killTimer);
    this._killTimer = setTimeout(() => {
      this._killTimer = null;
      if (child.exitCode === null && child.signalCode === null) {
        killProcessTree(child);
      }
    }, 1500);
    this._killTimer.unref?.();
    child.once("close", () => {
      if (this._killTimer) {
        clearTimeout(this._killTimer);
        this._killTimer = null;
      }
    });
  }
}

let _singleton = null;
let _exitHookRegistered = false;

export async function startLlamaServer(modelPath, options = {}) {
  if (!_exitHookRegistered) {
    _exitHookRegistered = true;
    process.once("exit", () => stopLlamaServer());
  }
  const resolvedModel = modelPath ? path.resolve(modelPath) : "";
  const requestedPort = Number(options.port ?? 8080);

  if (_singleton && (_singleton.state === "ready" || _singleton.state === "starting")) {
    const sameTarget = _singleton.modelPath === resolvedModel && Number(_singleton.options.port) === requestedPort;
    if (sameTarget) {
      return _singleton.start(options.timeoutMs);
    }
    const prevChild = _singleton._child;
    _singleton.stop();
    if (prevChild && prevChild.exitCode === null && prevChild.signalCode === null) {
      await new Promise(resolve => {
        const t = setTimeout(resolve, 2500);
        prevChild.once("close", () => { clearTimeout(t); resolve(); });
      });
    }
  }

  _singleton = new LlamaServerProcess(modelPath, options);
  return _singleton.start(options.timeoutMs);
}

export function stopLlamaServer() {
  _singleton?.stop();
  _singleton = null;
}

export function getLlamaServerState() {
  if (!_singleton) return { state: "stopped", apiBase: null };
  return {
    state: _singleton.state,
    apiBase: _singleton.state === "ready" ? _singleton.apiBase : null
  };
}

/**
 * Pick the first free TCP port from `[8080, 11434, 1234]` or an ephemeral OS port.
 * @param {number[]} [preferredPorts]
 * @returns {Promise<number>}
 */
export async function pickFreePort(preferredPorts = [8080, ...DISCOVERY_PORTS]) {
  const uniquePorts = [...new Set(preferredPorts)].filter(p => Number.isInteger(p) && p > 0);
  for (const port of uniquePorts) {
    const free = await new Promise(resolve => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
    });
    if (free) return port;
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}
