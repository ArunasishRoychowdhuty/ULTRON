import { spawn } from "node:child_process";
import os from "node:os";
import { readJson, writeJson } from "../ultron-memory/store.mjs";
import { discoverLocalServer, normalizeOpenAIBase, probeOpenAIBase, assessLocalModelFit } from "../../ultron-engines/ultron-local-llm/probe.mjs";
import { resolveSpecialistProfile, SPECIALIST_MODEL_ROLES } from "./specialist-roles.mjs";

const revealCache = new Map();

function modelMatchesList(availableModels, candidate) {
  const target = String(candidate || "").trim();
  if (!target || !Array.isArray(availableModels) || !availableModels.length) return false;
  return availableModels.some(m => m === target || m.startsWith(target + ":") || m.split("/").pop() === target);
}

/**
 * Choose between configured local `fastModel` (quick tool calling / coding)
 * and `analysisModel` (Bengali/Indic multilingual + deep reasoning/planning)
 * while preserving single-model behavior when dual roles are not configured.
 */
export function selectLocalModelForTask({ text = "", kind = "chat", taskType = "", local = {}, availableModels = null } = {}) {
  const primary = String(local?.model || "").trim();
  const fastModel = String(local?.fastModel || "").trim();
  const analysisModel = String(local?.analysisModel || "").trim();
  const hasList = Array.isArray(availableModels) && availableModels.length > 0;
  const pickFirstAvailable = (candidates) => {
    const clean = candidates.filter(Boolean);
    if (!clean.length) return "";
    if (!hasList) return clean[0];
    return clean.find(c => modelMatchesList(availableModels, c)) || clean[0];
  };

  if (!fastModel && !analysisModel) {
    return { model: primary, role: "primary", reasoningMode: "default", reason: "single_configured_model" };
  }

  const prompt = String(text || "").trim();
  const normKind = String(kind || "chat").trim().toLowerCase();
  const normTaskType = String(taskType || "").trim().toLowerCase();
  const explicitFast = /\bminicpm\b/i.test(prompt);
  const explicitAnalysis = /\bqwen\b/i.test(prompt);
  const hasIndicScript = /[\u0980-\u0DFF]/u.test(prompt);
  const deepKind = ["research", "analysis", "deep_research", "architecture_review", "planning"].includes(normKind)
    || ["research", "analysis", "deep_research", "architecture_review"].includes(normTaskType);
  const deepPrompt = /\b(analy[sz]e|analysis|deep\s*dive|explain|why|compare|comparison|architect|architecture|plan|planning|strategy|research|summarize|summary|pros\s+and\s+cons|root\s+cause|think\s+deeply|step[\s-]by[\s-]step|reason)\b/i.test(prompt)
    || /(বিশ্লেষণ|বিস্তারিত\s*(বিশ্লেষণ|ব্যাখ্যা|পর্যালোচনা)|তুলনা|তুলনামূলক|গভীরভাবে|কারণ\s*নির্ণয়|কারণ\s*নির্ণয়|রুট\s*কজ|স্থাপত্য|আর্কিটেকচার|পরিকল্পনা|গবেষণা|ধাপে\s*ধাপে|প্রমাণসহ|যুক্তি\s*দিয়ে|যুক্তি\s*দিয়ে|ডিজাইন\s*রিভিউ)/u.test(prompt);

  // Bengali/Indic input is not, by itself, a deep-reasoning task. Fast model
  // handles ordinary Bangla commands, hardware checks and tool execution.
  const useAnalysis = !explicitFast && (explicitAnalysis || deepKind || deepPrompt);
  const preferredOrder = useAnalysis
    ? [analysisModel, primary, fastModel]
    : [fastModel, primary, analysisModel];
  const chosen = pickFirstAvailable(preferredOrder);
  const actualRole = (chosen && chosen === analysisModel)
    ? "analysis"
    : ((chosen && chosen === fastModel) ? "fast" : "primary");
  const reasoningMode = (useAnalysis && (deepKind || deepPrompt || explicitAnalysis)) ? "low" : "none";
  const reason = explicitFast ? "explicit_fast_model"
    : explicitAnalysis ? "explicit_analysis_model"
    : (deepKind || deepPrompt) ? "deep_analysis_or_reasoning"
    : hasIndicScript ? "bengali_fast_command"
    : "fast_tool_or_chat";

  return { model: chosen, role: actualRole, reasoningMode, reason };
}

function runPowerShell(script, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => out += d.toString());
    child.stderr.on("data", d => err += d.toString());
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(out.trim()) : reject(new Error(err || "PowerShell DPAPI operation failed")));
    child.stdin.end(input);
  });
}

async function protect(secret) {
  if (!secret) return "";
  if (process.platform !== "win32") throw new Error("Secure API-key storage currently requires Windows DPAPI.");
  const script = "$raw=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString $raw -AsPlainText -Force; ConvertFrom-SecureString $s";
  return runPowerShell(script, secret);
}

async function reveal(encrypted) {
  if (!encrypted) return "";
  if (process.platform !== "win32") return "";
  if (revealCache.has(encrypted)) return revealCache.get(encrypted);
  const script = "$raw=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString $raw; [Console]::Out.Write([Net.NetworkCredential]::new('', $s).Password)";
  const plain = await runPowerShell(script, encrypted);
  if (revealCache.size >= 16) revealCache.clear();
  revealCache.set(encrypted, plain);
  return plain;
}

export async function getPublicProviderConfig() {
  const cfg = await readJson("providers.json", {});
  const localCfg = cfg.local || {};
  const hasLocalModel = Boolean(localCfg.model || localCfg.fastModel || localCfg.analysisModel);
  return {
    mode: cfg.mode || "hybrid",
    cloud: { apiBase: cfg.cloud?.apiBase || "", model: cfg.cloud?.model || "", configured: Boolean(cfg.cloud?.model && cfg.cloud?.apiBase && (cfg.cloud?.apiKeyEncrypted || process.env.ULTRON_CLOUD_API_KEY)) },
    local: {
      apiBase: localCfg.apiBase || "",
      model: localCfg.model || "",
      ...(localCfg.fastModel ? { fastModel: localCfg.fastModel } : {}),
      ...(localCfg.analysisModel ? { analysisModel: localCfg.analysisModel } : {}),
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
  const modelIds = {
    primary: pub.local.model || "",
    fast: pub.local.fastModel || pub.local.model || "",
    analysis: pub.local.analysisModel || ""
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

export async function saveProviderConfig(input) {
  const current = await readJson("providers.json", {});
  const next = { mode: ["hybrid","cloud","local"].includes(input.mode) ? input.mode : (current.mode || "hybrid") };
  for (const key of ["cloud","local"]) {
    const hasSrc = Object.hasOwn(input, key) && input[key] && typeof input[key] === "object";
    const src = hasSrc ? input[key] : {};
    const old = current[key] || {};
    const apiBase = Object.hasOwn(src, "apiBase") ? String(src.apiBase ?? "").trim() : (old.apiBase || "");
    const model = Object.hasOwn(src, "model") ? String(src.model ?? "").trim() : (old.model || "");
    let apiKeyEncrypted = old.apiKeyEncrypted || "";
    if (src.clearApiKey === true) {
      apiKeyEncrypted = "";
    } else if (Object.hasOwn(src, "apiKey") && String(src.apiKey ?? "").trim()) {
      apiKeyEncrypted = await protect(String(src.apiKey).trim());
    }
    const extraLocal = key === "local"
      ? {
          ...(Object.hasOwn(src, "fastModel")
            ? (String(src.fastModel ?? "").trim() ? { fastModel: String(src.fastModel).trim() } : {})
            : (old.fastModel ? { fastModel: old.fastModel } : {})),
          ...(Object.hasOwn(src, "analysisModel")
            ? (String(src.analysisModel ?? "").trim() ? { analysisModel: String(src.analysisModel).trim() } : {})
            : (old.analysisModel ? { analysisModel: old.analysisModel } : {})),
          specialists: (() => {
            const inputRoles = src.specialists && typeof src.specialists === "object" ? src.specialists : old.specialists || {};
            const clean = {};
            for (const role of Object.keys(SPECIALIST_MODEL_ROLES)) {
              const entry = inputRoles[role];
              if (!entry || typeof entry !== "object") continue;
              const model = String(entry.model || "").trim().slice(0, 160);
              const provider = ["local", "cloud", "auto"].includes(entry.provider) ? entry.provider : "auto";
              if (model) clean[role] = { model, provider };
            }
            return clean;
          })())
        }
      : {};
    next[key] = { apiBase, model, ...extraLocal, apiKeyEncrypted };
  }
  await writeJson("providers.json", next);
  revealCache.clear();
  return getPublicProviderConfig();
}

export function normalizeLocalApiBase(apiBase) {
  const raw = String(apiBase || "").trim();
  if (!raw) return "";
  return normalizeOpenAIBase(raw);
}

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
  const targets = loaded.filter(name => name !== keep);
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
        if (apiKey) return { apiBase: p.apiBase, model: specialistProfile?.model && specialistProfile.provider === "cloud" ? specialistProfile.model : p.model, apiKey, provider: "cloud", ...(specialistProfile ? { specialistRole: specialistProfile.role } : {}) };
      }
      continue;
    }

    const apiKey = process.env.ULTRON_LOCAL_API_KEY || await reveal(p.apiKeyEncrypted) || "ollama";
    const baseSelection = selectLocalModelForTask({
      text: options.text || "", kind, taskType: options.taskType || "", local: p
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
      // Avoid swapping a warm analysis model back to the fast role for ordinary turns.
      // With MAX_LOADED_MODELS=1 this reuses the already resident model for the
      // KEEP_ALIVE window, reducing repeated 5-15 second load/unload cycles.
      if ((probe.serverType === "ollama" || options.forceWarmModelReuse === true) &&
          finalSelection.role !== "analysis" && local.analysisModel &&
          local.analysisModel !== finalSelection.model) {
        const loadedModels = await getLoadedOllamaModels(normalizedBase, apiKey, options.timeoutMs || 1500);
        const warmAnalysisModel = loadedModels.find(name => modelMatchesList([name], local.analysisModel));
        if (warmAnalysisModel) {
          finalSelection = {
            ...finalSelection,
            model: warmAnalysisModel,
            role: "analysis",
            reasoningMode: "none",
            reason: "reuse_warm_analysis_model"
          };
        }
      }

      // Validate the selected model's actual on-disk size before asking Ollama
      // to load it. A configured analysis model can be much larger than the
      // machine's safe budget even when the primary model fits.
      let modelFit = await assessLocalModelFit(normalizedBase, finalSelection.model, {
        timeoutMs: options.timeoutMs,
        maxSafeModelMB: options.maxSafeModelMB,
        availableMemoryMB: options.availableMemoryMB,
        reserveMemoryMB: options.reserveMemoryMB,
        apiKey
      }).catch(() => ({ hardwareFit: "unknown", fitsRam: null, modelSizeMB: null }));

      let modelLifecycle = null;
      if (modelFit.fitsRam === false && probe.serverType === "ollama") {
        // Free the previous model before judging the next one; otherwise
        // RAM checks incorrectly reject every model swap on a 1-model host.
        modelLifecycle = await freeOtherOllamaModels(normalizedBase, apiKey, finalSelection.model, {
          timeoutMs: options.timeoutMs
        }).catch(error => ({ ok: false, unloaded: [], error: error.message }));
        if (modelLifecycle.unloaded?.length) {
          modelFit = await assessLocalModelFit(normalizedBase, finalSelection.model, {
            timeoutMs: options.timeoutMs,
            maxSafeModelMB: options.maxSafeModelMB,
            reserveMemoryMB: options.reserveMemoryMB,
            apiKey
          }).catch(() => ({ hardwareFit: "unknown", fitsRam: null, modelSizeMB: null }));
        }
      }

      if (modelFit.fitsRam === false) {
        const candidates = [...new Set([local.fastModel, local.model, local.analysisModel]
          .map(x => String(x || "").trim())
          .filter(x => x && x !== finalSelection.model))];
        let safeFallback = null;
        for (const candidate of candidates) {
          if (probe.models?.length && !modelMatchesList(probe.models, candidate)) continue;
          const candidateFit = await assessLocalModelFit(normalizedBase, candidate, {
            timeoutMs: options.timeoutMs,
            maxSafeModelMB: options.maxSafeModelMB,
            availableMemoryMB: options.availableMemoryMB,
            reserveMemoryMB: options.reserveMemoryMB,
            apiKey
          }).catch(() => ({ hardwareFit: "unknown", fitsRam: null, modelSizeMB: null }));
          if (candidateFit.fitsRam === true) {
            safeFallback = { model: candidate, fit: candidateFit, discovered: false };
            break;
          }
        }
        if (!safeFallback && options.allowDiscoveredFallback !== false && Array.isArray(probe.models)) {
          const extraCandidates = probe.models
            .map(x => String(x || "").trim())
            .filter(x => x && x !== finalSelection.model && !candidates.includes(x));
          const fittingDiscovered = [];
          for (const candidate of extraCandidates) {
            const candidateFit = await assessLocalModelFit(normalizedBase, candidate, {
              timeoutMs: options.timeoutMs,
              maxSafeModelMB: options.maxSafeModelMB,
              availableMemoryMB: options.availableMemoryMB,
              reserveMemoryMB: options.reserveMemoryMB,
              apiKey
            }).catch(() => ({ hardwareFit: "unknown", fitsRam: null, modelSizeMB: null }));
            if (candidateFit.fitsRam === true) {
              fittingDiscovered.push({ model: candidate, fit: candidateFit, discovered: true });
            }
          }
          fittingDiscovered.sort((a, b) => Number(b.fit?.modelSizeMB || 0) - Number(a.fit?.modelSizeMB || 0));
          if (fittingDiscovered.length) safeFallback = fittingDiscovered[0];
        }
        if (!safeFallback) {
          const fitReason = modelFit.hardwareFit === "insufficient_free_ram"
            ? "does not fit currently available free RAM ("
              + (modelFit.availableMemoryMB ?? "unknown") + " MB free; "
              + (modelFit.modelSizeMB ?? "unknown") + " MB model plus "
              + (modelFit.reserveMemoryMB ?? "unknown") + " MB reserve required)"
            : "exceeds the configured hardware model-size limit ("
              + (modelFit.modelSizeMB ?? "unknown") + " MB model; "
              + (modelFit.maxSafeModelMB ?? "unknown") + " MB limit)";
          localErrors.push(
            "Local model " + finalSelection.model + " " + fitReason
            + ", and no configured fallback has a verified safe memory budget."
          );
          continue;
        }
        const fallbackRole = safeFallback.discovered
          ? "fast"
          : (safeFallback.model === local.fastModel
            ? "fast"
            : (safeFallback.model === local.model ? "primary" : "analysis"));
        finalSelection = {
          model: safeFallback.model,
          role: fallbackRole,
          reasoningMode: "none",
          reason: safeFallback.discovered ? "low_ram_discovered_fallback" : "oversized_model_safe_fallback"
        };
        modelFit = safeFallback.fit;
      }

      return {
        apiBase: normalizedBase,
        model: finalSelection.model,
        apiKey,
        provider: "local",
        probe,
        modelFit,
        modelLifecycle,
        selectedRole: finalSelection.role,
        reasoningMode: finalSelection.reasoningMode,
        routingReason: finalSelection.reason
      };
    }

    if (shouldAutoDiscover) {
      const disc = await discoverLocalServer({ timeoutMs: options.timeoutMs });
      const discoveredModel = p.model || disc.models?.[0] || "";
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
