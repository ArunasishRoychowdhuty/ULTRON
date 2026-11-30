import { spawn } from "node:child_process";
import { readJson, writeJson } from "../memory/store.mjs";
import { discoverLocalServer, normalizeOpenAIBase, probeOpenAIBase } from "../../engines/local-llm/probe.mjs";

const revealCache = new Map();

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
  return {
    mode: cfg.mode || "hybrid",
    cloud: { apiBase: cfg.cloud?.apiBase || "", model: cfg.cloud?.model || "", configured: Boolean(cfg.cloud?.model && cfg.cloud?.apiBase && (cfg.cloud?.apiKeyEncrypted || process.env.ULTRON_CLOUD_API_KEY)) },
    local: { apiBase: cfg.local?.apiBase || "", model: cfg.local?.model || "", configured: Boolean(cfg.local?.model && cfg.local?.apiBase) }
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
    next[key] = { apiBase, model, apiKeyEncrypted };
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

export async function resolveProvider(kind = "chat", options = {}) {
  const cfg = await readJson("providers.json", {});
  const local = cfg.local || {}, cloud = cfg.cloud || {};
  const mode = cfg.mode || "hybrid";
  const order = mode === "local" ? [local] : mode === "cloud" ? [cloud] :
    (["chat","private"].includes(kind) ? [local, cloud] : [cloud, local]);
  const shouldProbeLocal = options.probeLocal !== false;
  const shouldAutoDiscover = options.autoDiscover === true || process.env.ULTRON_LOCAL_AUTO_DISCOVER === "1";
  const localErrors = [];

  for (const p of order) {
    if (p === cloud) {
      if (p.model && p.apiBase) {
        const apiKey = process.env.ULTRON_CLOUD_API_KEY || await reveal(p.apiKeyEncrypted);
        if (apiKey) return { apiBase: p.apiBase, model: p.model, apiKey, provider: "cloud" };
      }
      continue;
    }

    const apiKey = process.env.ULTRON_LOCAL_API_KEY || await reveal(p.apiKeyEncrypted) || "ollama";
    if (p.model && p.apiBase) {
      let normalizedBase;
      try {
        normalizedBase = normalizeLocalApiBase(p.apiBase);
      } catch (err) {
        localErrors.push("Invalid local API base URL: " + err.message);
        continue;
      }
      if (!shouldProbeLocal) {
        return { apiBase: normalizedBase, model: p.model, apiKey, provider: "local" };
      }
      const probe = await probeLocalModel(normalizedBase, p.model, { apiKey, timeoutMs: options.timeoutMs });
      if (!probe.ok) {
        localErrors.push(`Local model server at ${normalizedBase} is not ready (${probe.error || "offline"}).`);
        continue;
      }
      if (probe.modelFound === false && options.allowMissingModel !== true) {
        localErrors.push(`Local model "${p.model}" not found at ${normalizedBase} (available: ${probe.models.join(", ")}).`);
        continue;
      }
      return { apiBase: normalizedBase, model: p.model, apiKey, provider: "local", probe };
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
    throw new Error(localErrors.join(" ") + " Start Ollama/LM Studio/llama-server or switch provider mode.");
  }
  throw new Error("No model configured. Open Settings and add a Cloud model or a Local OpenAI-compatible model.");
}
