import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DATA_ROOT, readJson, writeJson } from "../../Ultrons.Memory/store/store.mjs";
import { discoverLocalServer, normalizeOpenAIBase, probeOpenAIBase, assessLocalModelFit } from "../local-llm/probe.mjs";
import { resolveSpecialistProfile, resolveCognitiveProfile, SPECIALIST_MODEL_ROLES } from "./specialist-roles.mjs";

const revealCache = new Map();

function modelMatchesList(availableModels, candidate) {
  const target = String(candidate || "").trim();
  if (!target || !Array.isArray(availableModels) || !availableModels.length) return false;
  return availableModels.some(m => m === target || m.startsWith(target + ":") || m.split("/").pop() === target);
}

/**
 * Select one canonical local Brain Model. Fast/deep are reasoning modes
 * over the same weights; no task role selects or downloads another model.
 */
export function selectLocalModelForTask({ text = "", kind = "chat", taskType = "", agentId = "", local = {}, freeMemoryMB = null } = {}) {
  // One downloaded local brain is selected for every task. "fast" and
  // "analysis" are reasoning modes, not separate model IDs.
  const model = String(local?.model || local?.fastModel || local?.analysisModel || "").trim();
  const prompt = String(text || "").trim();
  const normKind = String(kind || "").trim().toLowerCase();
  const normTaskType = String(taskType || "").trim().toLowerCase();
  const deepKind = ["research", "analysis", "deep_research", "architecture_review", "planning"].includes(normKind)
    || ["research", "analysis", "deep_research", "architecture_review"].includes(normTaskType);
  const deepPrompt = /\b(analy[sz]e|analysis|deep\s*dive|explain|why|compare|comparison|architect|architecture|plan|planning|strategy|research|summarize|summary|pros\s+and\s+cons|root\s+cause|think\s+deeply|step[\s-]by[\s-]step|reason)\b/i.test(prompt)
    || /(বিশ্লেষণ|বিস্তারিত\s*(বিশ্লেষণ|ব্যাখ্যা|পর্যালোচনা)|তুলনা|তুলনামূলক|গভীরভাবে|কারণ\s*নির্ণয়|কারণ\s*নির্ণয়|রুট\s*কজ|স্থাপত্য|আর্কিটেকচার|পরিকল্পনা|গবেষণা|ধাপে\s*ধাপে|প্রমাণসহ|যুক্তি\s*দিয়ে|যুক্তি\s*দিয়ে|ডিজাইন\s*রিভিউ)/u.test(prompt);
  const deep = deepKind || deepPrompt;
  const cognitive = resolveCognitiveProfile({ role: deep ? "deep" : "", agentId, text: prompt, taskType: normTaskType, config: local });
  const freeMB = freeMemoryMB !== null && freeMemoryMB !== undefined ? Number(freeMemoryMB) : Math.round(os.freemem() / 1048576);
  const ramCap = freeMB < 900 ? 256 : freeMB < 1500 ? 512 : cognitive.maxTokensHint;
  const maxTokensHint = Math.min(cognitive.maxTokensHint, ramCap);
  return {
    model,
    role: deep ? "analysis" : "fast",
    reasoningMode: deep ? "low" : (cognitive.reasoningEffort === "high" ? "low" : "none"),
    reason: deep ? "single_model_deep_reasoning" : "single_model_fast_tool",
    cognitiveProfile: cognitive.role,
    recommendedTemperature: cognitive.recommendedTemperature,
    maxTokensHint
  };
}

const LINUX_SECRET_PREFIX = "ultron-aes256gcm:v1:";

async function getOrCreateLocalSecretKey() {
  const keyPath = path.join(DATA_ROOT, ".ultron-secret.key");
  try {
    const raw = (await fs.readFile(keyPath, "utf8")).trim();
    const buf = Buffer.from(raw, "base64");
    if (buf.length === 32) return buf;
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  await fs.mkdir(DATA_ROOT, { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  await fs.writeFile(keyPath, key.toString("base64"), { encoding: "utf8", mode: 0o600, flag: "wx" }).catch(async err => {
    if (err?.code !== "EEXIST") throw err;
  });
  const finalRaw = (await fs.readFile(keyPath, "utf8")).trim();
  const finalBuf = Buffer.from(finalRaw, "base64");
  if (finalBuf.length !== 32) throw new Error("Local secret key is invalid.");
  return finalBuf;
}

async function protect(secret) {
  if (!secret) return "";
  const key = await getOrCreateLocalSecretKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(secret), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${LINUX_SECRET_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

async function reveal(encrypted) {
  if (!encrypted) return "";
  if (revealCache.has(encrypted)) return revealCache.get(encrypted);
  if (!String(encrypted).startsWith(LINUX_SECRET_PREFIX)) return "";
  const parts = String(encrypted).slice(LINUX_SECRET_PREFIX.length).split(":");
  if (parts.length !== 3) return "";
  const [ivB64, tagB64, ctB64] = parts;
  try {
    const key = await getOrCreateLocalSecretKey();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
    if (revealCache.size >= 16) revealCache.clear();
    revealCache.set(encrypted, plain);
    return plain;
  } catch {
    return "";
  }
}

export async function getPublicProviderConfig() {
  const cfg = await readJson("providers.json", {});
  const localCfg = cfg.local || {};
  const singleBrainModel = String(localCfg.model || localCfg.fastModel || localCfg.analysisModel || "").trim();
  const hasLocalModel = Boolean(singleBrainModel);
  return {
    mode: cfg.mode || "hybrid",
    cloud: { apiBase: cfg.cloud?.apiBase || "", model: cfg.cloud?.model || "", configured: Boolean(cfg.cloud?.model && cfg.cloud?.apiBase && (cfg.cloud?.apiKeyEncrypted || process.env.ULTRON_CLOUD_API_KEY)) },
    local: {
      apiBase: localCfg.apiBase || "",
      model: singleBrainModel,
      singleBrainModel: true,
      specialists: Object.fromEntries(Object.keys(SPECIALIST_MODEL_ROLES).map(role => {
        const profile = resolveSpecialistProfile(role, localCfg);
        return [role, { model: profile.model, provider: profile.provider, configured: profile.configured, source: profile.source }];
      })),
      configured: Boolean(hasLocalModel && localCfg.apiBase)
    }
  };
}

export async function getProviderReadiness({ probeLocal = true, timeoutMs = 1500 } = {}) {
  const pub = await getPublicProviderConfig();
  const unknown = {
    configured: pub.local.configured,
    endpointReachable: false,
    modelPresent: null,
    modelSizeMB: null,
    hardwareFit: "unknown",
    fitsRam: null,
    generationVerified: false
  };
  const singleModel = pub.local.model || "";
  const modelIds = {
    primary: singleModel,
    fast: singleModel,
    planner: singleModel,
    deep: singleModel,
    vision: singleModel,
    engineer: singleModel
  };
  const modelReadiness = {};
  if (pub.local.configured && probeLocal) {
    const unique = [...new Set(Object.values(modelIds).filter(Boolean))];
    const assessed = await Promise.all(unique.map(async model => [
      model,
      await assessLocalModelFit(pub.local.apiBase, model, { timeoutMs }).catch(() => ({ ...unknown, error: "model_assessment_failed" }))
    ]));
    const byModel = Object.fromEntries(assessed);
    for (const [role, model] of Object.entries(modelIds)) {
      modelReadiness[role] = model ? { model, ...(byModel[model] || unknown) } : { model: "", configured: false, ...unknown };
    }
  } else {
    for (const [role, model] of Object.entries(modelIds)) {
      modelReadiness[role] = { model, ...unknown };
    }
  }
  const primaryAssessment = modelReadiness.primary || unknown;
  return {
    mode: pub.mode,
    cloud: {
      ...pub.cloud,
      generationVerified: false
    },
    local: {
      ...pub.local,
      ...primaryAssessment,
      models: modelReadiness
    }
  };
}

export function isProviderConfiguredForMode(readiness) {
  const mode = String(readiness?.mode || "").toLowerCase();
  const localConfigured = Boolean(readiness?.local?.configured);
  const cloudConfigured = Boolean(readiness?.cloud?.configured);
  if (mode === "local") return localConfigured;
  if (mode === "cloud") return cloudConfigured;
  if (mode === "hybrid") return localConfigured || cloudConfigured;
  return false;
}

export async function saveProviderConfig(input) {
  const current = await readJson("providers.json", {});
  const next = { mode: ["hybrid", "cloud", "local"].includes(input.mode) ? input.mode : (current.mode || "hybrid") };

  for (const key of ["cloud", "local"]) {
    const hasSrc = Object.hasOwn(input, key) && input[key] && typeof input[key] === "object";
    const src = hasSrc ? input[key] : {};
    const old = current[key] || {};
    const apiBase = Object.hasOwn(src, "apiBase") ? String(src.apiBase ?? "").trim() : (old.apiBase || "");
    const model = Object.hasOwn(src, "model")
      ? String(src.model ?? "").trim()
      : String(old.model || old.fastModel || old.analysisModel || "").trim();
    let apiKeyEncrypted = old.apiKeyEncrypted || "";
    if (src.clearApiKey === true) {
      apiKeyEncrypted = "";
    } else if (Object.hasOwn(src, "apiKey") && String(src.apiKey ?? "").trim()) {
      apiKeyEncrypted = await protect(String(src.apiKey).trim());
    }

    // Persist one canonical local brain model. Legacy fast/analysis and
    // per-specialist model overrides are intentionally not carried forward.
    next[key] = key === "local"
      ? { apiBase, model, apiKeyEncrypted }
      : { apiBase, model, apiKeyEncrypted };
  }

  await writeJson("providers.json", next);
  revealCache.clear();
  return getPublicProviderConfig();
}

export const normalizeLocalApiBase = apiBase => {
  const raw = String(apiBase || "").trim();
  return raw ? normalizeOpenAIBase(raw) : "";
};

export async function probeLocalModel(apiBase, expectedModel = "", options = {}) {
  if (!apiBase || !String(apiBase).trim()) {
    return { ok: false, reachable: false, apiBase: "", models: [], modelFound: null, error: "Local API base URL is not configured." };
  }
  return probeOpenAIBase(apiBase, { model: expectedModel, ...options });
}

export async function discoverLocalProviders(options = {}) {
  return discoverLocalServer(options);
}

export async function unloadOllamaModels(apiBase, apiKey = "", keepModel = "", options = {}) {
  let origin;
  try { origin = new URL(normalizeLocalApiBase(apiBase)).origin; }
  catch (error) { return { ok: false, unloaded: [], error: error.message }; }

  const headers = { accept: "application/json", "content-type": "application/json" };
  if (apiKey) headers.authorization = "Bearer " + apiKey;
  const timeoutMs = Math.max(1000, Math.min(10000, Number(options.timeoutMs) || 5000));
  const beforeMemoryMB = Math.round(os.freemem() / (1024 * 1024));
  const listResponse = await fetch(origin + "/api/ps", {
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  }).catch(error => null);
  if (!listResponse?.ok) {
    return { ok: false, unloaded: [], beforeMemoryMB, error: "Ollama /api/ps could not be read." };
  }
  const payload = await listResponse.json().catch(() => ({}));
  const loaded = (payload.models || []).map(item => String(item?.name || item?.model || "")).filter(Boolean);
  const keep = String(keepModel || "").trim();
  const targets = loaded.filter(name => !modelMatchesList([name], keep));
  const unloaded = [];
  const failures = [];

  for (const model of targets) {
    const response = await fetch(origin + "/api/generate", {
      method: "POST",
      headers,
      body: JSON.stringify({ model, prompt: "", stream: false, keep_alive: 0 }),
      signal: AbortSignal.timeout(timeoutMs)
    }).catch(error => null);
    if (response?.ok) {
      await response.json().catch(() => ({}));
      unloaded.push(model);
    } else {
      failures.push(model);
    }
  }
  if (unloaded.length) await new Promise(resolve => setTimeout(resolve, 350));
  const afterMemoryMB = Math.round(os.freemem() / (1024 * 1024));
  return {
    ok: failures.length === 0,
    previouslyLoaded: loaded,
    unloaded,
    failedToUnload: failures,
    keptModel: keep,
    beforeMemoryMB,
    afterMemoryMB,
    releasedMemoryMB: Math.max(0, afterMemoryMB - beforeMemoryMB)
  };
}

/**
 * Reconcile the live Ollama model set before the memory-fit check. Ollama is
 * configured for a single loaded model; explicit keep_alive:0 makes the
 * unload visible and returns host RAM before the next model is considered.
 */
async function freeOtherOllamaModels(apiBase, apiKey, keepModel, options = {}) {
  const result = await unloadOllamaModels(apiBase, apiKey, keepModel, options);
  return result;
}

async function getLoadedOllamaModels(apiBase, apiKey = "", timeoutMs = 1500) {
  let origin;
  try { origin = new URL(normalizeLocalApiBase(apiBase)).origin; }
  catch { return []; }
  const headers = { accept: "application/json" };
  if (apiKey) headers.authorization = "Bearer " + apiKey;
  const response = await fetch(origin + "/api/ps", {
    headers, signal: AbortSignal.timeout(Math.max(250, Math.min(5000, Number(timeoutMs) || 1500)))
  }).catch(() => null);
  if (!response?.ok) return [];
  const payload = await response.json().catch(() => ({}));
  return (Array.isArray(payload.models) ? payload.models : [])
    .map(item => String(item?.name || item?.model || "").trim()).filter(Boolean);
}

export async function resolveProvider(kind = "chat", options = {}) {
  const cfg = await readJson("providers.json", {});
  const local = cfg.local || {}, cloud = cfg.cloud || {};
  const mode = cfg.mode || "hybrid";
  const cognitiveHint = resolveCognitiveProfile({
    role: options.specialistRole || "",
    agentId: options.agentId || "",
    text: options.text || "",
    taskType: options.taskType || "",
    config: local
  });
  const specialistProfile = options.specialistRole
    ? resolveSpecialistProfile(options.specialistRole, local)
    : null;
  const order = specialistProfile?.provider === "local" ? [local, cloud]
    : specialistProfile?.provider === "cloud" ? [cloud, local]
    : mode === "local" ? [local] : mode === "cloud" ? [cloud] :
      (["chat","private"].includes(kind) ? [local, cloud] : [cloud, local]);
  const shouldProbeLocal = options.probeLocal !== false;
  const shouldAutoDiscover = options.autoDiscover === true || process.env.ULTRON_LOCAL_AUTO_DISCOVER === "1";
  const localErrors = [];

  for (const p of order) {
    if (p === cloud) {
      if (p.model && p.apiBase) {
        const apiKey = process.env.ULTRON_CLOUD_API_KEY || await reveal(p.apiKeyEncrypted);
        if (apiKey) return {
          apiBase: p.apiBase,
          model: specialistProfile?.model && specialistProfile.provider === "cloud" ? specialistProfile.model : p.model,
          apiKey,
          provider: "cloud",
          cognitiveProfile: cognitiveHint.role,
          recommendedTemperature: cognitiveHint.recommendedTemperature,
          maxTokensHint: cognitiveHint.maxTokensHint,
          ...(specialistProfile ? { specialistRole: specialistProfile.role } : {})
        };
      }
      continue;
    }

    const apiKey = process.env.ULTRON_LOCAL_API_KEY || await reveal(p.apiKeyEncrypted) || "ollama";
    const baseSelection = selectLocalModelForTask({
      text: options.text || "", kind, taskType: options.taskType || "", agentId: options.agentId || "", local: p
    });
    const selection = specialistProfile?.model && p === local && specialistProfile.provider !== "cloud"
      ? { ...baseSelection, model: specialistProfile.model, role: specialistProfile.role, reason: "configured_specialist_role" }
      : baseSelection;
    if (selection.model && p.apiBase) {
      let normalizedBase;
      try {
        normalizedBase = normalizeLocalApiBase(p.apiBase);
      } catch (err) {
        localErrors.push("Invalid local API base URL: " + err.message);
        continue;
      }
      if (!shouldProbeLocal) {
        return {
          apiBase: normalizedBase,
          model: selection.model,
          apiKey,
          provider: "local",
          selectedRole: selection.role,
          reasoningMode: selection.reasoningMode,
          routingReason: selection.reason,
          cognitiveProfile: selection.cognitiveProfile,
          recommendedTemperature: selection.recommendedTemperature,
          maxTokensHint: selection.maxTokensHint,
          ...(specialistProfile ? { specialistRole: specialistProfile.role } : {})
        };
      }
      const probe = await probeLocalModel(normalizedBase, selection.model, { apiKey, timeoutMs: options.timeoutMs });
      if (!probe.ok) {
        localErrors.push(`Local model server at ${normalizedBase} is not ready (${probe.error || "offline"}).`);
        continue;
      }
      let finalSelection = selection;
      if (probe.modelFound === false) {
        const reselected = selectLocalModelForTask({
          text: options.text || "",
          kind,
          taskType: options.taskType || "",
          local: p,
          availableModels: probe.models
        });
        if (reselected.model && modelMatchesList(probe.models, reselected.model)) {
          finalSelection = reselected;
        } else if (options.allowMissingModel !== true) {
          localErrors.push(`Local model "${selection.model}" not found at ${normalizedBase} (available: ${probe.models.join(", ")}).`);
          continue;
        }
      }
      // Validate the selected model's actual on-disk size before asking Ollama
      // to load it. A configured analysis model can be much larger than the
      // machine's safe budget even when the primary model fits.
      let modelLifecycle = null;
      if (probe.serverType === "ollama") {
        modelLifecycle = await unloadOllamaModels(normalizedBase, apiKey, finalSelection.model, {
          timeoutMs: options.timeoutMs
        }).catch(error => ({ ok: false, unloaded: [], failedToUnload: ["unknown"], error: error.message }));
        if (!modelLifecycle.ok) {
          localErrors.push("Could not enforce the single-resident-model policy: " + String(modelLifecycle.error || modelLifecycle.failedToUnload?.join(", ") || "model unload failed"));
          continue;
        }
      }

      let modelFit = await assessLocalModelFit(normalizedBase, finalSelection.model, {
        timeoutMs: options.timeoutMs,
        maxSafeModelMB: options.maxSafeModelMB,
        availableMemoryMB: options.availableMemoryMB,
        reserveMemoryMB: options.reserveMemoryMB,
        apiKey
      }).catch(() => ({ hardwareFit: "unknown", fitsRam: null, modelSizeMB: null }));

      if (modelFit.fitsRam === false) {
        const fitReason = modelFit.hardwareFit === "insufficient_free_ram"
          ? "does not fit currently available free RAM (" + (modelFit.availableMemoryMB ?? "unknown") +
            " MB free; " + (modelFit.modelSizeMB ?? "unknown") + " MB model plus " +
            (modelFit.reserveMemoryMB ?? "unknown") + " MB reserve required)"
          : "exceeds the configured hardware model-size limit (" + (modelFit.modelSizeMB ?? "unknown") +
            " MB model; " + (modelFit.maxSafeModelMB ?? "unknown") + " MB limit)";
        localErrors.push("The configured single brain model " + finalSelection.model + " " + fitReason +
          ". ULTRON will not silently switch to or download another model.");
        continue;
      }

      return {
        apiBase: normalizedBase,
        model: finalSelection.model,
        apiKey,
        provider: "local",
        probe,
        contextLength: Number(probe?.contextLength || 0) || null,
        modelFit,
        modelLifecycle,
        selectedRole: finalSelection.role,
        reasoningMode: finalSelection.reasoningMode,
        routingReason: finalSelection.reason,
        cognitiveProfile: finalSelection.cognitiveProfile,
        recommendedTemperature: finalSelection.recommendedTemperature,
        maxTokensHint: finalSelection.maxTokensHint
      };
    }

    if (shouldAutoDiscover) {
      const disc = await discoverLocalServer({ timeoutMs: options.timeoutMs });
      const discoveredModel = String(p.model || "").trim();
      if (disc.found && discoveredModel) {
        return { apiBase: disc.apiBase, model: discoveredModel, apiKey, provider: "local", autoDiscovered: true, probe: disc };
      }
    }
  }

  if (localErrors.length) {
    throw new Error(localErrors.join(" ") + " Start Ollama (11434) or switch provider mode.");
  }
  throw new Error("No model configured. Open Settings and add a Cloud model or a Local OpenAI-compatible model.");
}
