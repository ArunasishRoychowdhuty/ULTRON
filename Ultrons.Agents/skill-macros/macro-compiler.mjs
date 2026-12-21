import fsSync from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_ROOT, readJson, updateJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";

const MACRO_STORE_FILE = "skill-macros.json";
const MAX_MACRO_STEPS = 12;

export const SAFE_MACRO_TOOLS = Object.freeze(new Set([
  "get_pc_status",
  "local_llm_status",
  "search_memory",
  "linux_metrics",
  "linux_power_status",
  "linux_windows",
  "linux_focus",
  "linux_manage_window",
  "linux_compositor",
  "linux_mpris",
  "linux_audio_apps",
  "linux_inotify",
  "linux_dbus_native",
  "launch_app",
  "linux_system_action",
  "linux_uia_tree",
  "linux_uia_read_text",
  "linux_uia_action",
  "list_app_adapters",
  "run_app_workflow",
  "linux_system_inspect",
  "desktop_companion_status",
  "privileged_broker_status",
  "system_graph_status"
]));

const MUTATING_MACRO_TOOLS = new Set(["linux_uia_action", "linux_focus", "linux_manage_window", "linux_compositor", "linux_mpris", "linux_audio_apps", "launch_app", "linux_system_action", "run_app_workflow"]);

function normalizeText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function validateMacroSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_MACRO_STEPS) {
    throw new Error(`Macro requires 1..${MAX_MACRO_STEPS} deterministic tool steps.`);
  }
  return steps.map((step, index) => {
    const tool = String(step?.tool || "").trim();
    if (!SAFE_MACRO_TOOLS.has(tool)) {
      throw new Error(`Step ${index + 1} tool '${tool}' is not in the deterministic safe macro allowlist.`);
    }
    const args = step?.args && typeof step.args === "object" && !Array.isArray(step.args) ? step.args : {};
    if (tool === "launch_app") {
      const app = String(args.app || "").trim().toLowerCase();
      if (!new Set(["editor", "calculator", "files", "firefox", "edge", "chrome", "gimp", "vscode", "vlc"]).has(app)) {
        throw new Error("Macro app launch is limited to safe built-in Linux application presets.");
      }
    }
    if (tool === "linux_manage_window") {
      if (!["minimize", "maximize", "restore", "tile"].includes(String(args.action || "").toLowerCase()) ||
          ((!Number.isSafeInteger(Number(args.hwnd)) || Number(args.hwnd) <= 0) && !String(args.title || args.app || "").trim())) {
        throw new Error("Macro window control is limited to minimize/maximize/restore/tile on a verified window ID.");
      }
    }
    if (tool === "linux_compositor") {
      if (!["status", "windows", "workspaces", "focus", "tile", "switch_workspace", "move_window_to_workspace"].includes(String(args.action || "").toLowerCase())) {
        throw new Error("Macro compositor control is limited to status/windows/workspaces/focus/tile/workspace actions.");
      }
    }
    if (tool === "linux_mpris") {
      if (!["players", "status", "song_info", "play", "pause", "play_pause", "next", "previous", "stop", "seek"].includes(String(args.action || "").toLowerCase())) {
        throw new Error("Macro MPRIS control is limited to standard playback/status actions.");
      }
    }
    if (tool === "linux_audio_apps") {
      if (!["list", "set", "mute", "unmute", "toggle_mute", "volume_up", "volume_down", "duck", "unduck"].includes(String(args.action || "").toLowerCase())) {
        throw new Error("Macro per-app audio control is limited to allowlisted stream actions.");
      }
    }
    if (tool === "linux_dbus_native") {
      if (!["brightness_get", "brightness_set", "network_state", "network_details", "wifi_scan", "power_profile_get"].includes(String(args.action || "").toLowerCase())) {
        throw new Error("Macro D-Bus action is limited to safe brightness/network/power read or brightness_set.");
      }
    }
    if (tool === "linux_system_action") {
      const params = args.params && typeof args.params === "object" ? args.params : {};
      const act = String(args.action || "").toLowerCase();
      if (!["audio_volume", "brightness_get", "brightness_set"].includes(act) ||
          (act === "audio_volume" && !["get", "mute", "unmute", "toggle_mute", "volume_up", "volume_down"].includes(String(params.key || "").toLowerCase()))) {
        throw new Error("Macro system actions are limited to allowlisted audio volume or brightness commands.");
      }
    }
    return { tool, args };
  });
}

/**
 * Compile a verified multi-step workflow into a zero-LLM deterministic Skill Macro.
 */
export async function compileSkillMacro({
  id = "",
  name,
  description = "",
  triggers = [],
  steps = [],
  source = "owner"
}) {
  const cleanName = String(name || "").trim().slice(0, 120);
  if (cleanName.length < 3) throw new Error("Macro name must be at least 3 characters.");
  const validatedSteps = validateMacroSteps(steps);
  const normalizedTriggers = Array.from(new Set(
    (Array.isArray(triggers) ? triggers : [triggers])
      .map(t => String(t || "").trim())
      .filter(t => t.length >= 3)
  )).slice(0, 12);
  if (!normalizedTriggers.length) {
    normalizedTriggers.push(cleanName.toLowerCase());
  }

  const macroId = String(id || cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || randomUUID().slice(0, 8));
  const now = new Date().toISOString();
  let saved = null;

  await updateJson(MACRO_STORE_FILE, { items: [] }, db => {
    const existing = db.items.find(x => x.id === macroId);
    const record = {
      id: macroId,
      name: cleanName,
      description: String(description || "").trim().slice(0, 400),
      triggers: normalizedTriggers,
      steps: validatedSteps,
      source: String(source || "owner"),
      runCount: existing ? Number(existing.runCount || 0) : 0,
      avgLatencyMs: existing ? Number(existing.avgLatencyMs || 0) : 0,
      lastRunAt: existing?.lastRunAt || null,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    if (existing) {
      Object.assign(existing, record);
    } else {
      db.items.unshift(record);
    }
    saved = record;
    return db;
  });

  appendAuditEntry({
    trustTier: "L2",
    action: "skill_macro_compiled",
    actor: String(source || "owner"),
    detail: { macroId, steps: validatedSteps.length, triggers: normalizedTriggers }
  });
  return saved;
}

export async function listSkillMacros() {
  const db = await readJson(MACRO_STORE_FILE, { items: [] });
  return Array.isArray(db?.items) ? db.items : [];
}

export async function matchSkillMacro(queryText) {
  const q = normalizeText(queryText);
  if (!q) return null;
  const macros = await listSkillMacros();
  let best = null;
  let bestLen = 0;
  for (const m of macros) {
    if (q === normalizeText(m.id) || q === normalizeText(m.name)) return m;
    for (const trig of (m.triggers || [])) {
      const norm = normalizeText(trig);
      if (norm && q.includes(norm) && norm.length > bestLen) {
        best = m;
        bestLen = norm.length;
      }
    }
  }
  return best;
}

/**
 * Execute a compiled macro deterministically with zero LLM inference calls.
 */
export async function runCompiledMacro(macroIdOrQuery, { dryRun = false, executor } = {}) {
  const macros = await listSkillMacros();
  const macro = macros.find(m => m.id === macroIdOrQuery || normalizeText(m.name) === normalizeText(macroIdOrQuery))
    || await matchSkillMacro(macroIdOrQuery);
  if (!macro) {
    throw new Error("Compiled skill macro not found: " + String(macroIdOrQuery || ""));
  }

  const hasMutating = macro.steps.some(s => MUTATING_MACRO_TOOLS.has(s.tool));
  if (!dryRun && hasMutating && fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error("ULTRON emergency kill-switch is active; mutating skill macro blocked.");
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      macroId: macro.id,
      name: macro.name,
      llmCalls: 0,
      steps: macro.steps
    };
  }

  if (typeof executor !== "function") {
    throw new Error("A deterministic tool executor function is required.");
  }

  const t0 = Date.now();
  const stepResults = [];
  for (const step of macro.steps) {
    const stepStart = Date.now();
    const output = await executor(step.tool, step.args);
    stepResults.push({
      tool: step.tool,
      durationMs: Date.now() - stepStart,
      output
    });
  }
  const durationMs = Date.now() - t0;

  await updateJson(MACRO_STORE_FILE, { items: [] }, db => {
    const target = db.items.find(m => m.id === macro.id);
    if (target) {
      const prevCount = Number(target.runCount || 0);
      const prevAvg = Number(target.avgLatencyMs || 0);
      target.runCount = prevCount + 1;
      target.avgLatencyMs = Math.round(((prevAvg * prevCount) + durationMs) / target.runCount);
      target.lastRunAt = new Date().toISOString();
    }
    return db;
  }).catch(() => {});

  appendAuditEntry({
    trustTier: hasMutating ? "L2" : "L0",
    action: "skill_macro_executed",
    actor: "macro-jit",
    detail: { macroId: macro.id, steps: macro.steps.length, durationMs, llmCalls: 0 }
  });
  await logEvent("skill", `Zero-LLM macro executed: ${macro.name} (${durationMs}ms)`).catch(() => {});

  return {
    ok: true,
    macroId: macro.id,
    name: macro.name,
    llmCalls: 0,
    durationMs,
    stepResults
  };
}
