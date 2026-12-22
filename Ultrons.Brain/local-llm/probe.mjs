/**
 * Ultrons.Brain/local-llm/probe.mjs
 * Zero-dependency probe and auto-discovery for OpenAI-compatible local LLM servers
 * (Ollama on 11434, LM Studio on 1234) and local GGUF model files.
 */

import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Well-known local inference ports in priority order. */
export const DISCOVERY_PORTS = [11434, 1234];

export const PORT_PROVIDER_HINTS = {
  11434: "ollama",
  1234: "lmstudio"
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
  const isLiveHostCheck = options.availableMemoryMB === undefined;
  const mmapWorkingSetEligible = isLiveHostCheck
    && fitsHardwareBudget === true
    && modelSizeMB !== null
    && modelSizeMB <= 2000;
  const requiredMemoryMB = alreadyLoaded
    ? loadedReserveMB
    : (modelSizeMB !== null
      ? (mmapWorkingSetEligible
        ? Math.round(modelSizeMB * 0.78) + Math.min(reserveMemoryMB, 384)
        : modelSizeMB + reserveMemoryMB)
      : null);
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

function extractModelContextLengths(payload) {
  const out = {};
  const list = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload?.models) ? payload.models : []);
  for (const m of list) {
    const id = String(m?.id || m?.name || m?.model || "").trim();
    const ctx = Number(m?.context_length ?? m?.max_model_len ?? m?.context_window ?? m?.n_ctx ?? 0);
    if (id && Number.isFinite(ctx) && ctx > 0) out[id] = ctx;
  }
  return out;
}

function resolveReportedContextLength(contextMap, expectedModel, models = []) {
  const target = String(expectedModel || "").trim();
  if (target && contextMap[target]) return contextMap[target];
  if (target) {
    const hit = Object.keys(contextMap).find(k => k === target || k.startsWith(target + ":") || k.split("/").pop() === target);
    if (hit) return contextMap[hit];
  }
  if (models.length === 1 && contextMap[models[0]]) return contextMap[models[0]];
  return null;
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
      const modelContextLengths = extractModelContextLengths(json);
      const contextLength = resolveReportedContextLength(modelContextLengths, options.model, models);
      const portNum = Number(new URL(apiBase).port || 0);
      return {
        ok: true,
        reachable: true,
        apiBase,
        models,
        modelContextLengths,
        contextLength,
        modelFound: matchesExpectedModel(models, options.model),
        latencyMs: Date.now() - started,
        serverType: PORT_PROVIDER_HINTS[portNum] || "openai-compatible"
      };
    }

    // Fallback probe on Ollama /api/tags
    const origin = new URL(apiBase).origin;
    if (res.status === 404 || res.status === 405) {
      for (const [suffix, serverType] of [["/api/tags", "ollama"]]) {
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
 * Full local-LLM readiness snapshot: port auto-discovery (Ollama / LM Studio),
 * discovered GGUF weights, and actionable recommendation.
 */
export async function localLlmStatus() {
  const [serverDiscovery, ggufModels] = await Promise.all([
    discoverLocalServer(),
    findLocalGgufModels()
  ]);

  let recommendation;
  if (serverDiscovery.found) {
    recommendation = serverDiscovery.models.length
      ? `Local server active on port ${serverDiscovery.port} (${serverDiscovery.serverType}) with ${serverDiscovery.models.length} model(s): ${serverDiscovery.models.slice(0, 3).join(", ")}`
      : `Local server active on port ${serverDiscovery.port} (${serverDiscovery.serverType}).`;
  } else {
    recommendation = "Start Ollama on http://127.0.0.1:11434 to run ULTRON local models.";
  }

  return {
    serverDiscovery,
    ggufModels,
    hybridEngine: {
      experimental: false,
      activeInDefaultChat: true,
      defaultChatRoute: "Ultrons.Brain/orchestrator/agents.mjs -> runAssistantTurn()"
    },
    recommendation
  };
}
