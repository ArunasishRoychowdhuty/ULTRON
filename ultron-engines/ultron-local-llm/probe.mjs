/**
 * ultron-engines/ultron-local-llm/probe.mjs
 * Zero-dependency probe and auto-discovery for OpenAI-compatible local LLM servers
 * (Ollama on 11434, LM Studio on 1234, llama.cpp / llama-server on 8080).
 *
 * Also locates user-space llama-server.exe installed via WinGet (ggml.llamacpp)
 * and scans safe user directories for GGUF model files sized for 8 GB RAM laptops.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

/** Well-known local inference ports in priority order. */
export const DISCOVERY_PORTS = [11434, 1234, 8080];

export const PORT_PROVIDER_HINTS = {
  11434: "ollama",
  1234: "lmstudio",
  8080: "llama.cpp"
};

const DEFAULT_PROBE_TIMEOUT_MS = 2500;
const MAX_GGUF_FOR_8GB_MB = 3200;

export async function assessLocalModelFit(apiBase, expectedModel = "", options = {}) {
  const configured = Boolean(String(apiBase || "").trim() && String(expectedModel || "").trim());
  const totalMemoryMB = Math.round(os.totalmem() / (1024 ** 2));
  const availableMemoryMB = Math.max(0, Math.round(
    Number(options.availableMemoryMB) || (os.freemem() / (1024 ** 2))
  ));
  const reserveMemoryMB = Math.max(256, Math.round(Number(options.reserveMemoryMB) || 512));
  const maxSafeModelMB = Math.max(
    1024,
    Math.round(Number(options.maxSafeModelMB) || Math.min(4200, totalMemoryMB * 0.55))
  );
  if (!configured) {
    return {
      configured: false,
      endpointReachable: false,
      modelPresent: null,
      modelSizeMB: null,
      maxSafeModelMB,
      hardwareFit: "unknown",
      fitsRam: null,
      generationVerified: false,
      serverType: "unconfigured",
      error: "Local API base URL or model is not configured."
    };
  }
  const probe = await probeOpenAIBase(apiBase, {
    model: expectedModel,
    timeoutMs: options.timeoutMs,
    apiKey: options.apiKey
  });
  let modelSizeMB = null;
  let alreadyLoaded = false;
  let origin = "";
  let tagsHeaders = { accept: "application/json" };
  if (probe.reachable) {
    try {
      origin = new URL(probe.apiBase || normalizeOpenAIBase(apiBase)).origin;
      if (options.apiKey) tagsHeaders.authorization = "Bearer " + options.apiKey;
      const tagsRes = await fetch(origin + "/api/tags", {
        method: "GET",
        headers: tagsHeaders,
        signal: AbortSignal.timeout(Math.min(Number(options.timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS, 1500))
      }).catch(() => null);
      if (tagsRes?.ok) {
        const tags = await tagsRes.json().catch(() => null);
        const match = (tags?.models || []).find(m =>
          m?.name === expectedModel || m?.model === expectedModel || String(m?.name || "").startsWith(expectedModel + ":")
        );
        if (match && Number(match.size) > 0) {
          modelSizeMB = +(Number(match.size) / (1024 * 1024)).toFixed(1);
        }
      }
    } catch {}
  }
  if (modelSizeMB === null) {
    const ggufs = await findLocalGgufModels().catch(() => []);
    const targetLower = String(expectedModel).toLowerCase();
    const hit = ggufs.find(g => g.name.toLowerCase() === targetLower || g.path.toLowerCase() === targetLower);
    if (hit && hit.sizeMB > 0) modelSizeMB = hit.sizeMB;
  }
  const fitsHardwareBudget = modelSizeMB !== null ? modelSizeMB <= maxSafeModelMB : null;
  const loadedReserveMB = Math.min(reserveMemoryMB, 256);
  if (
    probe.reachable && origin && fitsHardwareBudget === true
    && modelSizeMB !== null && availableMemoryMB < modelSizeMB + reserveMemoryMB
    && availableMemoryMB >= loadedReserveMB
  ) {
    try {
      const psRes = await fetch(origin + "/api/ps", {
        method: "GET",
        headers: tagsHeaders,
        signal: AbortSignal.timeout(Math.min(Number(options.timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS, 1000))
      }).catch(() => null);
      if (psRes?.ok) {
        const ps = await psRes.json().catch(() => null);
        alreadyLoaded = Boolean((ps?.models || []).find(m =>
          m?.name === expectedModel || m?.model === expectedModel || String(m?.name || "").startsWith(expectedModel + ":")
        ));
      }
    } catch {}
  }
  const requiredMemoryMB = alreadyLoaded ? loadedReserveMB : (modelSizeMB !== null ? modelSizeMB + reserveMemoryMB : null);
  const fitsAvailableRam = requiredMemoryMB !== null
    ? availableMemoryMB >= requiredMemoryMB
    : null;
  const fitsRam = modelSizeMB !== null
    ? Boolean(fitsHardwareBudget && fitsAvailableRam)
    : null;
  const hardwareFit = modelSizeMB === null
    ? "unknown"
    : (!fitsHardwareBudget ? "oversized" : (!fitsAvailableRam ? "insufficient_free_ram" : "fits"));
  return {
    configured: true,
    endpointReachable: Boolean(probe.reachable),
    modelPresent: probe.modelFound,
    alreadyLoaded,
    modelSizeMB,
    maxSafeModelMB,
    totalMemoryMB,
    availableMemoryMB,
    reserveMemoryMB,
    fitsHardwareBudget,
    fitsAvailableRam,
    hardwareFit,
    fitsRam,
    generationVerified: false,
    serverType: probe.serverType || "unknown",
    availableModels: probe.models || [],
    ...(probe.error ? { error: probe.error } : {})
  };
}

/**
 * Resolve the WinGet user-scope package directory for ggml.llamacpp.
 * Scans `%LOCALAPPDATA%\Microsoft\WinGet\Packages` dynamically if needed.
 * @returns {string}
 */
export function resolveWingetLlamaDir() {
  if (process.env.ULTRON_LLAMA_DIR) {
    return path.resolve(process.env.ULTRON_LLAMA_DIR);
  }
  const packagesRoot = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "Microsoft",
    "WinGet",
    "Packages"
  );
  const exact = path.join(packagesRoot, "ggml.llamacpp_Microsoft.Winget.Source_8wekyb3d8bbwe");
  if (fs.existsSync(exact)) return exact;
  try {
    const entries = fs.readdirSync(packagesRoot, { withFileTypes: true });
    const match = entries.find(e => e.isDirectory() && e.name.startsWith("ggml.llamacpp"));
    if (match) return path.join(packagesRoot, match.name);
  } catch { /* ignore when WinGet dir does not exist */ }
  return exact;
}

/**
 * Normalize an OpenAI-compatible local base URL to end with `/v1`.
 * Accepts `http://127.0.0.1:11434`, `http://127.0.0.1:11434/v1`, or
 * `http://127.0.0.1:8080/v1/chat/completions`.
 * @param {string} base
 * @returns {string}
 */
export function normalizeOpenAIBase(base) {
  const raw = String(base || "").trim();
  if (!raw) throw new Error("Local API base URL is empty.");
  const u = new URL(raw);
  if (!["http:", "https:"].includes(u.protocol)) {
    throw new Error("Local API base URL must use http or https.");
  }
  let cleanPath = u.pathname.replace(/\/+$/, "");
  if (cleanPath.endsWith("/chat/completions")) {
    cleanPath = cleanPath.slice(0, -"/chat/completions".length);
  }
  if (!cleanPath || cleanPath === "/") {
    cleanPath = "/v1";
  } else if (!cleanPath.endsWith("/v1")) {
    cleanPath = cleanPath + "/v1";
  }
  u.pathname = cleanPath;
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/+$/, "");
}

function extractModels(payload) {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.data)) {
    return payload.data.map(m => String(m?.id || m?.name || "")).filter(Boolean);
  }
  if (Array.isArray(payload.models)) {
    return payload.models.map(m => String(m?.name || m?.model || m?.id || "")).filter(Boolean);
  }
  return [];
}

function matchesExpectedModel(models, expectedModel) {
  if (!expectedModel) return null;
  if (!models.length) return null;
  const target = String(expectedModel).trim();
  return models.some(m => m === target || m.startsWith(target + ":") || m.split("/").pop() === target);
}

/**
 * Probe one OpenAI-compatible base URL for reachability and available models.
 * Distinguishes network unreachability (`reachable: false`) from HTTP responses
 * (`reachable: true`) and falls back to `/health` (llama.cpp) or `/api/tags` (Ollama)
 * when `/v1/models` returns 404.
 *
 * @param {string} base
 * @param {{ model?: string, apiKey?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ok: boolean, reachable: boolean, apiBase: string, models: string[], modelFound: boolean|null, latencyMs: number, serverType: string, error?: string}>}
 */
export async function probeOpenAIBase(base, options = {}) {
  const started = Date.now();
  let apiBase;
  try {
    apiBase = normalizeOpenAIBase(base);
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      apiBase: String(base || ""),
      models: [],
      modelFound: null,
      latencyMs: Date.now() - started,
      serverType: "unknown",
      error: err.message
    };
  }

  const timeoutMs = Math.max(250, Number(options.timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS);
  const headers = { accept: "application/json" };
  if (options.apiKey) headers.authorization = "Bearer " + options.apiKey;

  const modelsUrl = apiBase + "/models";
  try {
    const res = await fetch(modelsUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (res.ok) {
      const rawText = await res.text().catch(() => "");
      let json = null;
      try {
        json = rawText.trim() ? JSON.parse(rawText) : null;
      } catch {
        json = null;
      }
      const isValidModelsPayload = Boolean(
        json && typeof json === "object" && !Array.isArray(json) &&
        (Array.isArray(json.data) || Array.isArray(json.models))
      );
      if (!isValidModelsPayload) {
        return {
          ok: false,
          reachable: true,
          apiBase,
          models: [],
          modelFound: null,
          latencyMs: Date.now() - started,
          serverType: "unknown",
          error: "Invalid JSON /v1/models payload"
        };
      }
      const models = extractModels(json);
      const portNum = Number(new URL(apiBase).port || 0);
      return {
        ok: true,
        reachable: true,
        apiBase,
        models,
        modelFound: matchesExpectedModel(models, options.model),
        latencyMs: Date.now() - started,
        serverType: PORT_PROVIDER_HINTS[portNum] || "openai-compatible"
      };
    }

    // Fallback probes on root origin (llama-server /health, Ollama /api/tags)
    const origin = new URL(apiBase).origin;
    if (res.status === 404 || res.status === 405) {
      for (const [suffix, serverType] of [["/health", "llama.cpp"], ["/api/tags", "ollama"]]) {
        try {
          const alt = await fetch(origin + suffix, {
            method: "GET",
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(Math.min(timeoutMs, 1200))
          });
          if (alt.ok) {
            const altText = await alt.text().catch(() => "");
            let altJson = null;
            try {
              altJson = altText.trim() ? JSON.parse(altText) : null;
            } catch {
              altJson = null;
            }
            const validAlt = suffix === "/api/tags"
              ? Boolean(altJson && typeof altJson === "object" && Array.isArray(altJson.models))
              : Boolean(altJson && typeof altJson === "object" && !Array.isArray(altJson) && (altJson.ok === true || altJson.status === "ok" || altJson.status === "ready" || Array.isArray(altJson.models_loaded)));
            if (!validAlt) continue;
            const models = extractModels(altJson);
            return {
              ok: true,
              reachable: true,
              apiBase,
              models,
              modelFound: matchesExpectedModel(models, options.model),
              latencyMs: Date.now() - started,
              serverType
            };
          }
        } catch { /* ignore fallback error */ }
      }
    }

    return {
      ok: false,
      reachable: true,
      apiBase,
      models: [],
      modelFound: null,
      latencyMs: Date.now() - started,
      serverType: "unknown",
      error: "HTTP " + res.status
    };
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      apiBase,
      models: [],
      modelFound: null,
      latencyMs: Date.now() - started,
      serverType: "unknown",
      error: err?.cause?.code ? `${err.message} (${err.cause.code})` : (err?.message || "Connection failed")
    };
  }
}

/**
 * Auto-discover running OpenAI-compatible local LLM servers across ports 11434, 1234, 8080.
 * Probes all ports concurrently and selects the highest-priority live endpoint.
 *
 * @param {number[] | { ports?: number[], timeoutMs?: number, host?: string }} [portsOrOptions]
 * @returns {Promise<{found: boolean, apiBase?: string, port?: number, serverType?: string, models: string[], discovered: Array<object>, error?: string}>}
 */
export async function discoverLocalServer(portsOrOptions = DISCOVERY_PORTS) {
  const opts = Array.isArray(portsOrOptions)
    ? { ports: portsOrOptions }
    : (portsOrOptions || {});
  const ports = Array.isArray(opts.ports) && opts.ports.length ? opts.ports : DISCOVERY_PORTS;
  const host = opts.host || "127.0.0.1";
  const timeoutMs = Number(opts.timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS;

  const probes = await Promise.all(
    ports.map(async port => {
      const base = `http://${host}:${port}/v1`;
      const result = await probeOpenAIBase(base, { timeoutMs });
      return { port, ...result };
    })
  );

  const live = probes.filter(p => p.ok);
  if (live.length > 0) {
    const primary = live[0];
    return {
      found: true,
      apiBase: primary.apiBase,
      port: primary.port,
      serverType: primary.serverType,
      models: primary.models,
      discovered: live.map(p => ({
        port: p.port,
        apiBase: p.apiBase,
        serverType: p.serverType,
        models: p.models,
        latencyMs: p.latencyMs
      }))
    };
  }

  return {
    found: false,
    models: [],
    discovered: [],
    error: "No local LLM server responding on ports " + ports.join(", ")
  };
}

/**
 * Locate llama-server.exe in WinGet user-scope packages, WinGet Links, or PATH.
 * Runs purely in user space without UAC elevation.
 * @returns {string | null}
 */
export function findLlamaServerExe() {
  if (process.env.ULTRON_LLAMA_SERVER_EXE) {
    const envExe = path.resolve(process.env.ULTRON_LLAMA_SERVER_EXE);
    if (fs.existsSync(envExe)) return envExe;
  }

  const wingetDir = resolveWingetLlamaDir();
  const candidates = [
    path.join(wingetDir, "llama-server.exe"),
    path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "Microsoft",
      "WinGet",
      "Links",
      "llama-server.exe"
    )
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }

  const pathDirs = (process.env.PATH || process.env.Path || "").split(path.delimiter);
  for (const dir of pathDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, "llama-server.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Verify llama-server.exe runs cleanly in user space (no UAC) and capture its version.
 * @returns {Promise<{installed: boolean, userSpaceOnly: boolean, exe?: string, version?: string, error?: string}>}
 */
export async function checkLlamaServerInstall() {
  const exe = findLlamaServerExe();
  if (!exe) {
    return {
      installed: false,
      userSpaceOnly: true,
      error: "llama-server.exe not found. Install via: winget install --id ggml.llamacpp --scope user --accept-source-agreements"
    };
  }
  return new Promise(resolve => {
    const child = spawn(exe, ["--version"], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    let settled = false;
    const finish = payload => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ installed: true, userSpaceOnly: true, exe, version: "unknown (timeout)" });
    }, 5000);
    timer.unref?.();
    child.stdout.on("data", d => { out += d.toString(); });
    child.stderr.on("data", d => { out += d.toString(); });
    child.on("close", code => {
      const line = out.trim().split(/\r?\n/).find(Boolean) || "";
      if (code === 0 || line) {
        finish({ installed: true, userSpaceOnly: true, exe, version: line || "installed" });
      } else {
        finish({ installed: false, userSpaceOnly: true, exe, error: "llama-server exited with code " + code });
      }
    });
    child.on("error", err => {
      finish({ installed: false, userSpaceOnly: true, exe, error: err.message });
    });
  });
}

/**
 * Scan standard user-space model directories for local `.gguf` files.
 * @param {string[]} [extraDirs]
 * @returns {Promise<Array<{path: string, name: string, sizeMB: number, fits8GBRam: boolean}>>}
 */
export async function findLocalGgufModels(extraDirs = []) {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const dirs = [
    process.env.ULTRON_LOCAL_MODELS_DIR || "",
    path.join(localApp, "ULTRON", "models"),
    path.join(os.homedir(), ".ultron", "models"),
    path.join(os.homedir(), "models"),
    path.join(os.homedir(), ".cache", "lm-studio", "models"),
    ...extraDirs
  ].filter(Boolean);

  const seen = new Set();
  const found = [];

  async function scan(dir, depth = 0) {
    if (depth > 3) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await scan(full, depth + 1);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".gguf")) {
        const resolved = path.resolve(full);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        const st = await fsp.stat(resolved).catch(() => null);
        if (!st) continue;
        const sizeMB = Math.round((st.size / (1024 * 1024)) * 10) / 10;
        found.push({
          path: resolved,
          name: ent.name,
          sizeMB,
          fits8GBRam: sizeMB > 0 && sizeMB <= MAX_GGUF_FOR_8GB_MB
        });
      }
    }
  }

  for (const d of dirs) await scan(d);
  return found.sort((a, b) => a.sizeMB - b.sizeMB);
}

/**
 * Full local-LLM readiness snapshot: llama-server install, port auto-discovery,
 * discovered GGUF weights, and actionable recommendation.
 */
export async function localLlmStatus() {
  const [llamaServerInstall, serverDiscovery, ggufModels] = await Promise.all([
    checkLlamaServerInstall(),
    discoverLocalServer(),
    findLocalGgufModels()
  ]);

  let recommendation;
  if (serverDiscovery.found) {
    recommendation = serverDiscovery.models.length
      ? `Local server active on port ${serverDiscovery.port} (${serverDiscovery.serverType}) with ${serverDiscovery.models.length} model(s): ${serverDiscovery.models.slice(0, 3).join(", ")}`
      : `Local server active on port ${serverDiscovery.port} (${serverDiscovery.serverType}).`;
  } else if (!llamaServerInstall.installed) {
    recommendation = "Install portable llama.cpp without UAC: winget install --id ggml.llamacpp --scope user --accept-source-agreements";
  } else if (ggufModels.length > 0) {
    const best = ggufModels.find(m => m.fits8GBRam) || ggufModels[0];
    recommendation = `llama-server.exe ready (${llamaServerInstall.version}). Launch with ${best.name} (${best.sizeMB} MB).`;
  } else {
    recommendation = `llama-server.exe ready (${llamaServerInstall.version}), no running server on 11434/1234/8080 and no .gguf models found in user model dirs.`;
  }

  return {
    llamaServerInstall,
    serverDiscovery,
    ggufModels,
    hybridEngine: {
      experimental: true,
      activeInDefaultChat: false,
      defaultChatRoute: "ultron-core/ultron-orchestrator/agents.mjs -> runAssistantTurn()"
    },
    recommendation
  };
}
