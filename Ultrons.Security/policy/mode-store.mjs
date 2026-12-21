import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { DATA_ROOT, writeJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry, listAuditEntries } from "../../Ultrons.Memory/store/memory-db.mjs";

export const MODE_FILE = "agent-mode.json";
export const VALID_EXECUTION_MODES = Object.freeze(["normal", "autonomous"]);

export function normalizeExecutionMode(rawMode) {
  if (rawMode !== undefined && rawMode !== null && typeof rawMode !== "string") {
    throw new Error(`Unsupported ULTRON execution mode '${String(rawMode)}'. Use 'normal' or 'autonomous'.`);
  }
  const clean = String(rawMode || "").trim().toLowerCase();
  if (["autonomous", "auto", "personal_autonomous", "unattended"].includes(clean)) {
    return "autonomous";
  }
  if (["normal", "supervised", "approval", "strict", ""].includes(clean)) {
    return "normal";
  }
  throw new Error(`Unsupported ULTRON execution mode '${rawMode}'. Use 'normal' or 'autonomous'.`);
}

export function describeExecutionMode(mode) {
  const norm = normalizeExecutionMode(mode);
  if (norm === "autonomous") {
    return {
      mode: "autonomous",
      label: "Autonomous Mode",
      description: "ULTRON runs as an autonomous living ecosystem: executes full $HOME/authorized files, custom-cwd shell, git push, allowlisted Polkit/sudo OS tasks, full keyboard/mouse/app controls, and multi-agent missions end-to-end (catastrophic wipes, secrets, policy tampering, and MAYA web isolation remain guarded).",
      approvalsRequired: false,
      fileChanges: "auto_apply_with_backup",
      skills: "auto_enable",
      shellCommands: "allow_root_ready_except_destructive",
      desktopAndOsActions: "autonomous_full"
    };
  }
  return {
    mode: "normal",
    label: "Normal Mode",
    description: "ULTRON runs read-only inspection and memory recall freely, while file changes, new skills, shell commands, and mutating OS/app actions require owner approval.",
    approvalsRequired: true,
    fileChanges: "staged_for_owner_approval",
    skills: "disabled_until_owner_approval",
    shellCommands: "requires_owner_approval",
    desktopAndOsActions: "requires_owner_approval"
  };
}

function readEnvModeOverride() {
  const envOverride = process.env.ULTRON_EXECUTION_MODE;
  if (!envOverride) return null;
  try {
    return normalizeExecutionMode(envOverride);
  } catch {
    return null;
  }
}

export function getExecutionModeSync() {
  const envMode = readEnvModeOverride();
  if (envMode) return envMode;
  try {
    const file = path.join(DATA_ROOT, MODE_FILE);
    if (!fsSync.existsSync(file)) return "normal";
    const parsed = JSON.parse(fsSync.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "normal";
    return normalizeExecutionMode(parsed.mode);
  } catch {
    return "normal";
  }
}

async function recoverCorruptModeConfig(file, reason) {
  const backupPath = `${file}.corrupt-${Date.now()}`;
  await fs.copyFile(file, backupPath).catch(() => {});
  const recovered = {
    mode: "normal",
    updatedAt: new Date().toISOString(),
    updatedBy: "policy-recovery",
    recoveredFromCorrupt: true
  };
  await writeJson(MODE_FILE, recovered).catch(() => {});
  try {
    appendAuditEntry({
      trustTier: "L3",
      action: "execution_mode_recovered",
      actor: "policy-recovery",
      detail: { recoveredTo: "normal", reason: String(reason || "corrupted_config").slice(0, 300), backupPath }
    });
  } catch { /* best-effort audit on recovery */ }
  return "normal";
}

export async function getExecutionMode() {
  const envMode = readEnvModeOverride();
  if (envMode) return envMode;
  const file = path.join(DATA_ROOT, MODE_FILE);
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return "normal";
    return recoverCorruptModeConfig(file, err?.message || "read_error");
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.mode !== "string" || !parsed.mode.trim()) {
      return recoverCorruptModeConfig(file, "invalid_mode_schema");
    }
    return normalizeExecutionMode(parsed.mode);
  } catch (err) {
    return recoverCorruptModeConfig(file, err?.message || "invalid_json");
  }
}

export async function setExecutionMode(mode, { actor = "owner", reason = "" } = {}) {
  const next = normalizeExecutionMode(mode);
  const previousMode = await getExecutionMode();
  const cleanActor = String(actor || "owner").trim().slice(0, 64) || "owner";
  const cleanReason = String(reason || "").trim().slice(0, 300);
  const record = {
    mode: next,
    previousMode,
    updatedAt: new Date().toISOString(),
    updatedBy: cleanActor,
    ...(cleanReason ? { reason: cleanReason } : {})
  };
  await writeJson(MODE_FILE, record);
  appendAuditEntry({
    trustTier: "L3",
    action: "execution_mode_changed",
    actor: cleanActor,
    detail: { mode: next, previousMode, ...(cleanReason ? { reason: cleanReason } : {}) }
  });
  await logEvent("safety", `ULTRON execution mode switched to ${next.toUpperCase()}`, {
    mode: next,
    previousMode,
    actor: cleanActor
  });
  return { ...record, ...describeExecutionMode(next) };
}

export function getModeSwitchAuditLog({ limit = 50 } = {}) {
  return listAuditEntries({ limit, actionPrefix: "execution_mode_" });
}

export function isKillSwitchActiveSync(dataRoot = DATA_ROOT) {
  return fsSync.existsSync(path.join(dataRoot || DATA_ROOT, "KILL_SWITCH"));
}
