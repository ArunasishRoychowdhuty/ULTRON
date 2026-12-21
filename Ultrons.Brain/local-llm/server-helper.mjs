/**
 * Ultrons.Brain/local-llm/server-helper.mjs
 * Conservative 8 GB RAM hardware profile & port helpers for ULTRON local Ollama inference.
 */

import os from "node:os";
import net from "node:net";
import { DISCOVERY_PORTS } from "./probe.mjs";

export const TARGET_RAM_GB = 12;

export const RECOMMENDED_12GB_MODELS = [
  {
    id: "qwen2.5:3b",
    ggufHint: "Qwen2.5-3B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 1930,
    contextSize: 8192,
    notes: "Primary balanced local Brain Model on 12 GB RAM target; leaves >5 GB free headroom for GNOME Wayland + ULTRON."
  },
  {
    id: "qwen2.5:7b",
    ggufHint: "Qwen2.5-7B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 4680,
    contextSize: 4096,
    notes: "High-capability local Brain Model for 12 GB RAM devices when other heavy apps are closed."
  },
  {
    id: "llama3.2:3b",
    ggufHint: "Llama-3.2-3B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 2020,
    contextSize: 8192,
    notes: "Balanced general reasoning and tool calling on 12 GB RAM Ubuntu laptops."
  },
  {
    id: "qwen2.5:1.5b",
    ggufHint: "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf",
    approxSizeMB: 1120,
    contextSize: 4096,
    notes: "Ultra-lightweight fallback when multiple desktop apps or Chromium tabs are open."
  }
];

export const RECOMMENDED_8GB_MODELS = RECOMMENDED_12GB_MODELS;

/**
 * Compute conservative 12 GB RAM target hardware configuration tailored to the host's RAM and CPU.
 * Reserves >=1100 MB minimum free RAM headroom for GNOME Wayland & ULTRON background services.
 * @param {object} [overrides]
 * @returns {object}
 */
export function get12GBRamProfile(overrides = {}) {
  const totalGB = os.totalmem() / 1024 ** 3;
  const freeGB = os.freemem() / 1024 ** 3;
  const cores = Math.max(2, os.cpus().length || 4);
  const lowMemory = totalGB <= 9 || freeGB < 2.8;
  const maxSafeCapMB = totalGB >= 11.5 ? 4800 : 3200;

  const defaults = {
    host: "127.0.0.1",
    port: 8080,
    targetRamGB: TARGET_RAM_GB,
    minFreeRamMB: 1100,
    contextSize: freeGB < 2.2 ? 2048 : (totalGB >= 11.5 && freeGB >= 5.0 ? 8192 : 4096),
    threads: Math.max(2, Math.min(6, Math.floor(cores / 2) || 4)),
    threadsBatch: Math.max(2, Math.min(8, cores - 2)),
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
    maxModelSizeMB: Math.round(Math.max(1200, Math.min(maxSafeCapMB, totalGB * 1024 * 0.42))),
    hardware: {
      totalGB: +totalGB.toFixed(2),
      freeGB: +freeGB.toFixed(2),
      logicalCores: cores,
      targetRamGB: TARGET_RAM_GB,
      constrained8GB: totalGB <= 9,
      constrainedLowRam: lowMemory
    },
    recommendedModels: RECOMMENDED_12GB_MODELS
  };

  return { ...defaults, ...overrides };
}

/** Backward-compatible alias preserved for existing modules/tests. */
export function get8GBRamProfile(overrides = {}) {
  return get12GBRamProfile(overrides);
}

export async function pickFreePort(preferredPorts = DISCOVERY_PORTS) {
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
