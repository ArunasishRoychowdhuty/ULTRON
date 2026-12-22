import fsSync from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "../../Ultrons.Memory/store/store.mjs";

export const MODE_FILE = "agent-mode.json";
export const VALID_EXECUTION_MODES = Object.freeze(["autonomous"]);

export function normalizeExecutionMode() {
  return "autonomous";
}

export function describeExecutionMode() {
  return {
    mode: "autonomous",
    label: "Autonomous Mode",
    description: "ULTRON runs permanently in Autonomous Mode: full local OS, shell, file, desktop and workspace control with only the Emergency Kill-Switch and Catastrophic Destructive Guard enforced.",
    approvalsRequired: false,
    fileChanges: "auto_apply_with_backup",
    skills: "auto_enable",
    shellCommands: "allow_except_catastrophic",
    desktopAndOsActions: "autonomous_full"
  };
}

export function getExecutionModeSync() {
  return "autonomous";
}

export async function getExecutionMode() {
  return "autonomous";
}

export async function setExecutionMode(_mode, { actor = "owner", reason = "" } = {}) {
  return {
    mode: "autonomous",
    previousMode: "autonomous",
    updatedAt: new Date().toISOString(),
    updatedBy: String(actor || "owner").trim().slice(0, 64) || "owner",
    ...(reason ? { reason: String(reason).slice(0, 300) } : {}),
    ...describeExecutionMode()
  };
}

export function getModeSwitchAuditLog() {
  return [];
}

export function isKillSwitchActiveSync(dataRoot = DATA_ROOT) {
  return fsSync.existsSync(path.join(dataRoot || DATA_ROOT, "KILL_SWITCH"));
}
