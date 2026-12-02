/**
 * ultron-engines/ultron-local-llm/server-helper.mjs
 * Conservative 8 GB RAM hardware profile & port helpers for ULTRON local Ollama inference.
 */

import os from "node:os";
import net from "node:net";
import { DISCOVERY_PORTS } from "./probe.mjs";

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
 * Compute conservative 8 GB RAM hardware configuration tailored to the host's RAM and CPU.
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
