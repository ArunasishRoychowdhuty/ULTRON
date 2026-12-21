import { createHash } from "node:crypto";
import { readJson, updateJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { compileSkillMacro } from "./macro-compiler.mjs";

const STORE_FILE = "auto-macro-observations.json";
const REQUIRED_SUCCESS_COUNT = 2;
const MAX_WORKFLOW_STEPS = 6;
const OBSERVATION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const compiling = new Set();

const READ_ONLY_TOOLS = new Set([
  "get_pc_status", "local_llm_status", "search_memory", "linux_metrics",
  "linux_power_status", "linux_windows", "linux_uia_tree",
  "linux_uia_read_text", "list_app_adapters", "linux_system_inspect",
  "desktop_companion_status", "privileged_broker_status", "system_graph_status"
]);

const SAFE_APP_ACTIONS = new Set([
  "browser:discover_browsers", "browser:open_url_visible",
  "browser:inspect_window", "browser:list_workspace_dir",
  "browser:open_folder", "browser:navigate_active",
  "settings:list_pages", "calculator:calculate"
]);

const SENSITIVE_PROMPT_RE = /\b(password|passcode|otp|token|secret|api[ _-]?key|credential|sign[ -]?in|log[ -]?in|bank|payment|checkout|purchase|delete|remove|send|email|message)\b|পাসওয়ার্ড|পাসওয়ার্ড|ওটিপি|গোপন|পেমেন্ট|মুছে ফেল|ডিলিট|লগইন|সাইন ইন/iu;
const SENSITIVE_KEY_RE = /(password|passcode|otp|token|secret|api.?key|credential|authorization|cookie|session)/i;

function normalizeText(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[!?.,;:()[\]{}"'~|\\/]+/g, " ")
    .replace(/\s+/g, " ").trim();
}

function stableStringify(value) {
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort()
      .map(key => JSON.stringify(key) + ":" + stableStringify(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function hasSensitiveField(value, depth = 0) {
  if (depth > 8 || value == null) return false;
  if (Array.isArray(value)) return value.some(item => hasSensitiveField(item, depth + 1));
  if (typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) =>
    SENSITIVE_KEY_RE.test(key) || hasSensitiveField(item, depth + 1));
}

function validateAppWorkflow(args) {
  const app = String(args?.app || "").toLowerCase();
  const action = String(args?.action || "").toLowerCase();
  if (!SAFE_APP_ACTIONS.has(app + ":" + action)) return false;

  if (app === "calculator") {
    const expression = String(args.expression ?? args.params?.expression ?? "");
    return expression.length > 0 && expression.length <= 120 &&
      /^[\d\s.+*/()%\-]+$/.test(expression);
  }

  if (app === "browser" && action === "open_url_visible") {
    const rawUrl = String(args.url ?? args.params?.url ?? "");
    if (!rawUrl || rawUrl.length > 2048) return false;
    try {
      const url = new URL(rawUrl);
      return ["http:", "https:"].includes(url.protocol) &&
        !url.username && !url.password &&
        !/[?&](?:token|key|auth|session|password|code)=/i.test(url.search);
    } catch {
      return false;
    }
  }
  return true;
}

function validateObservedStep(step) {
  const tool = String(step?.tool || "").trim();
  const args = step?.args && typeof step.args === "object" && !Array.isArray(step.args) ? step.args : {};
  if (hasSensitiveField(args)) return null;
  if (READ_ONLY_TOOLS.has(tool)) return { tool, args };
  if (tool === "linux_focus") {
    const hwnd = Number(args.hwnd ?? args.targetHwnd ?? 0);
    const title = String(args.title || "").trim();
    return hwnd > 0 || title.length >= 2 ? { tool, args } : null;
  }
  if (tool === "run_app_workflow" && validateAppWorkflow(args)) return { tool, args };
  return null;
}

function isSuccessfulResult(output) {
  if (output == null || typeof output !== "object") return false;
  if (output.ok === false || output.error) return false;
  if (output.ok === true) return true;
  return Object.keys(output).length > 0;
}

export async function observeSuccessfulWorkflow({
  prompt = "", steps = [], requiredSuccessCount = REQUIRED_SUCCESS_COUNT
} = {}) {
  const normalizedPrompt = normalizeText(prompt);
  if (normalizedPrompt.length < 4 || normalizedPrompt.length > 180 || SENSITIVE_PROMPT_RE.test(normalizedPrompt)) {
    return { ok: false, observed: false, reason: "prompt_not_eligible" };
  }
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_WORKFLOW_STEPS) {
    return { ok: false, observed: false, reason: "step_count_out_of_range" };
  }

  const validated = [];
  for (const step of steps) {
    const safe = validateObservedStep(step);
    if (!safe) return { ok: false, observed: false, reason: "workflow_contains_non_auto_safe_action" };
    if (!isSuccessfulResult(step.output)) return { ok: false, observed: false, reason: "workflow_not_fully_verified" };
    validated.push(safe);
  }

  const signature = createHash("sha256")
    .update(normalizedPrompt + "\n" + stableStringify(validated)).digest("hex");
  const macroId = "auto-" + signature.slice(0, 20);
  const now = new Date().toISOString();
  const minCount = Math.max(2, Math.min(3, Number(requiredSuccessCount) || REQUIRED_SUCCESS_COUNT));
  let observation = null;

  await updateJson(STORE_FILE, { items: [] }, db => {
    const cutoff = Date.now() - OBSERVATION_TTL_MS;
    db.items = (Array.isArray(db.items) ? db.items : [])
      .filter(item => Date.parse(item.lastSeenAt || item.createdAt || "") >= cutoff);
    const existing = db.items.find(item => item.signature === signature);
    if (existing) {
      existing.successCount = Number(existing.successCount || 0) + 1;
      existing.lastSeenAt = now;
      observation = { ...existing };
    } else {
      observation = {
        signature, macroId, prompt: String(prompt).trim().slice(0, 180),
        normalizedPrompt, steps: validated, successCount: 1,
        compiled: false, createdAt: now, lastSeenAt: now
      };
      db.items.unshift(observation);
    }
    db.items = db.items.slice(0, 200);
    return db;
  });

  if (!observation || observation.successCount < minCount || observation.compiled || compiling.has(signature)) {
    return {
      ok: true, observed: true, compiled: false,
      successCount: Number(observation?.successCount || 0),
      requiredSuccessCount: minCount, macroId
    };
  }

  compiling.add(signature);
  try {
    const label = String(prompt).trim().replace(/\s+/g, " ").slice(0, 48);
    const macro = await compileSkillMacro({
      id: macroId,
      name: ("Auto: " + label).slice(0, 120),
      description: "Learned after repeated verified success; read-only and explicitly allowlisted app workflows only.",
      triggers: [String(prompt).trim().slice(0, 180)],
      steps: validated,
      source: "auto-detector"
    });

    await updateJson(STORE_FILE, { items: [] }, db => {
      const target = (db.items || []).find(item => item.signature === signature);
      if (target) {
        target.compiled = true;
        target.macroId = macro.id;
        target.compiledAt = new Date().toISOString();
      }
      return db;
    });

    appendAuditEntry({
      trustTier: "L1", action: "automatic_skill_macro_compiled",
      actor: "auto-macro-detector",
      detail: { macroId: macro.id, successCount: observation.successCount, steps: validated.length }
    });
    await logEvent("skill", "ULTRON auto-compiled a repeatable zero-LLM workflow", {
      macroId: macro.id, successCount: observation.successCount, steps: validated.length
    }).catch(() => {});

    return {
      ok: true, observed: true, compiled: true, macroId: macro.id,
      name: macro.name, successCount: observation.successCount,
      requiredSuccessCount: minCount
    };
  } finally {
    compiling.delete(signature);
  }
}

export async function getAutoMacroDetectorStatus() {
  const db = await readJson(STORE_FILE, { items: [] });
  const items = Array.isArray(db?.items) ? db.items : [];
  return {
    enabled: true,
    requiredSuccessCount: REQUIRED_SUCCESS_COUNT,
    eligibleActionPolicy: "read-only plus explicitly allowlisted app workflows",
    pendingObservations: items.filter(item => !item.compiled).length,
    compiledObservations: items.filter(item => item.compiled).length,
    recent: items.slice(0, 10).map(({ signature, prompt, successCount, compiled, macroId, lastSeenAt }) => ({
      signature: String(signature || "").slice(0, 12), prompt, successCount,
      compiled: Boolean(compiled), macroId: macroId || "", lastSeenAt: lastSeenAt || ""
    }))
  };
}
