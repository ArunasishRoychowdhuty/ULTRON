import { DATA_ROOT } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { CANONICAL_TOOL_ALIASES } from "../../Ultrons.Brain/orchestrator/agent-registry.mjs";
import { isKillSwitchActiveSync } from "./mode-store.mjs";

export { isKillSwitchActiveSync };

export const RISK_LEVELS = Object.freeze(["L0", "L1", "L2", "L3"]);
const verifiedPolicyDecisions = new WeakSet();

export function consumeVerifiedPolicyDecision(decision, expectedCanonicalTool = "") {
  if (!decision || typeof decision !== "object" || verifiedPolicyDecisions.has(decision) === false) return false;
  if (decision.allowed !== true || (expectedCanonicalTool && decision.canonicalTool !== expectedCanonicalTool)) return false;
  verifiedPolicyDecisions.delete(decision);
  return true;
}
export function resolveCanonicalTool(toolName, canonicalTool = "") {
  const raw = String(canonicalTool || toolName || "").trim();
  return CANONICAL_TOOL_ALIASES[raw] || raw;
}
export function isKnownTool(canonicalTool) { return Boolean(String(canonicalTool || "").trim()); }
export function classifyToolRisk(toolName) {
  const tool = resolveCanonicalTool(toolName);
  if (/^(?:privileged_service_restart|privileged_service_control)$/.test(tool)) return "L3";
  if (/^(?:run_shell_command|terminal_session|git_intelligence|patch_workspace_file|propose_file_change|run_goal_workflow|run_build_test_loop|run_skill_macro|escalate_capability_gap|launch_app|open_url|open_in_editor|run_app_workflow|desktop_app_control|mujoco_render|linux_packages|linux_system_action|linux_system_recover|linux_processes|linux_user_files|linux_type_text|linux_key_combo|linux_mouse|linux_focus|linux_manage_window|linux_compositor|linux_uia_action|linux_cli_hub|linux_wayland_portal|browser_open|browser_navigate|browser_click|browser_type|browser_eval|browser_select|web_workflow|web_download_to_file)$/.test(tool)) return "L2";
  if (/^(?:save_memory|memory_link_entity|save_owner_profile|sync_hermes|system_graph_rebuild|propose_skill|engineering_propose_changes|self_improvement_propose|compile_skill_macro|send_agent_message|delegate_agent_task|request_memory_handoff|schedule_personal_routine|delete_scheduled_routine|linux_mic_capture|linux_camera_capture)$/.test(tool)) return "L1";
  return "L0";
}
export function describeActionConsequences(toolName, args = {}, riskLevel = "L0") {
  const tool = resolveCanonicalTool(toolName);
  const action = args && typeof args === "object" ? String(args.action || "").trim() : "";
  if (tool === "run_shell_command" || tool === "terminal_session") return `Execute shell command '${String(args?.command || args?.input || "").slice(0, 120)}' (${riskLevel}).`;
  if (tool === "linux_packages") return `Package operation '${action || "inspect"}' on '${args?.id || args?.package || args?.query || "packages"}' (${riskLevel}).`;
  return `Execute '${tool}' with risk tier ${riskLevel}.`;
}
const FORK_BOMB_RE = /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/;
const DISK_DESTRUCTION_RE = /\b(?:mkfs(?:\.[a-z0-9_+-]+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gparted|sgdisk|gdisk|blkdiscard)\b|\bnvme\s+(?:format|sanitize)\b|\bhdparm\b[^;&|\n]*--security-erase\b/i;
const RAW_DEVICE = String.raw`\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|mmcblk[0-9a-z]*|dm-[0-9a-z]+)`;
const RAW_WRITE_RE = new RegExp(String.raw`\bdd\b[^;&|\n]*\bof\s*=\s*${RAW_DEVICE}\b|(?:>|\btee\s+(?:-a\s+)?|\bcat\s+[^;&|\n]*>)\s*${RAW_DEVICE}\b|\bshred\b[^;&|\n]*\s${RAW_DEVICE}\b`, "i");
const FIRMWARE_RE = /\bflashrom\b|\befibootmgr\b[^;&|\n]*(?:-B|--delete-bootnum|-O|--delete-bootorder)|(?:>|\btee\s+(?:-a\s+)?|\bcp\b[^;&|\n]*|\bmv\b[^;&|\n]*)\s*(?:\/boot(?:\/|\b)|\/sys\/firmware\/efi\b)/i;
const CORE_PACKAGE_RE = /(?:^|[;&|(\n])\s*(?:sudo\s+)?(?:apt|apt-get|aptitude|dpkg|snap)\b[^;&|\n]*\s(?:remove|purge|uninstall|--remove|--purge|-r)(?=\s|$)[^;&|\n]*\b(?:libc6|systemd|apt|dpkg|linux-image(?:-[a-z0-9.-]+)?|ubuntu-desktop)\b/i;
const RM_INVOCATION_RE = /(?:^|[;&|()\n]\s*)(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:\/[^\s/]+\/)*(?:rm|unlink|rmdir)\b[^;&|\n]*/gi;
const DANGEROUS_TARGET_RE = new RegExp(String.raw`(?:\/(?:\*|home(?:\/arun)?\/?\*?|etc\/?\*?|usr\/?\*?|var\/?\*?|boot\/?\*?|lib\/?\*?|bin\/?\*?|sbin\/?\*?|opt\/?\*?|root\/?\*?|(?=[\s;&|)]|$))|~(?:|\/\*)?|\$\{?HOME\}?(?:\/\*)?)(?=[\s;&|)]|$)`, "i");

export function checkCatastrophicCommand(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return { blocked: false };
  if (FORK_BOMB_RE.test(cmd)) return { blocked: true, category: "fork_bomb", message: "Catastrophic Destructive Guard: fork bomb blocked." };
  if (DISK_DESTRUCTION_RE.test(cmd)) return { blocked: true, category: "disk_destruction", message: "Catastrophic Destructive Guard: disk/partition destruction blocked." };
  if (RAW_WRITE_RE.test(cmd)) return { blocked: true, category: "raw_device_write", message: "Catastrophic Destructive Guard: raw block-device write blocked." };
  if (FIRMWARE_RE.test(cmd)) return { blocked: true, category: "firmware_destruction", message: "Catastrophic Destructive Guard: bootloader/firmware destruction blocked." };
  if (CORE_PACKAGE_RE.test(cmd)) return { blocked: true, category: "core_package_removal", message: "Catastrophic Destructive Guard: core OS package removal blocked." };
  for (const match of cmd.matchAll(RM_INVOCATION_RE)) {
    const segment = match[0];
    const tokens = segment.trim().split(/\s+/).slice(1);
    const targets = tokens.filter(token => !token.startsWith("-"));
    if (targets.some(token => DANGEROUS_TARGET_RE.test(token.replace(/^['"]|['"]$/g, "")))) {
      return { blocked: true, category: "root_wipe", message: "Catastrophic Destructive Guard: recursive root/home/system wipe blocked." };
    }
  }
  return { blocked: false };
}
function checkCatastrophicPackage(args = {}) {
  const action = String(args.action || "").trim().toLowerCase();
  const pkg = String(args.id || args.package || args.name || "").trim();
  if (/^(?:remove|purge|uninstall)$/.test(action) && /\b(?:libc6|systemd|apt|dpkg|linux-image(?:-[a-z0-9.-]+)?|ubuntu-desktop)\b/i.test(pkg)) {
    return { blocked: true, category: "core_package_removal", message: `Catastrophic Destructive Guard: removing core OS package '${pkg}' is blocked.` };
  }
  return { blocked: false };
}
export function checkProtectedOperation(toolName, args = {}, _executionMode = "autonomous") {
  const tool = resolveCanonicalTool(toolName);
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  if (isKillSwitchActiveSync() && tool !== "linux_release_inputs") {
    return { blocked: true, category: "kill_switch_active", message: "ULTRON emergency kill-switch is active." };
  }
  if (tool === "run_shell_command" || tool === "terminal_session") {
    const cmd = tool === "terminal_session"
      ? String(safeArgs.command || safeArgs.input || (["start", "send_input"].includes(String(safeArgs.action || "").toLowerCase()) ? "" : "ok")).trim()
      : String(safeArgs.command || "").trim();
    if (!cmd && (tool === "run_shell_command" || String(safeArgs.action || "").toLowerCase() === "start")) {
      return { blocked: true, category: "empty_command", message: "Shell command cannot be empty." };
    }
    return checkCatastrophicCommand(cmd);
  }
  if (tool === "linux_packages") return checkCatastrophicPackage(safeArgs);
  return { blocked: false };
}
export function evaluatePolicy({
  toolName = "",
  canonicalTool = "",
  args = {},
  actorRole = "assistant",
  missionId = "",
  killSwitchActive = null,
  audit = true,
  dataRoot = DATA_ROOT
} = {}) {
  const rawTool = String(toolName || canonicalTool || "").trim();
  const resolvedTool = resolveCanonicalTool(rawTool, canonicalTool);
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const mode = "autonomous";
  const killSwitch = typeof killSwitchActive === "boolean" ? killSwitchActive : isKillSwitchActiveSync(dataRoot);
  const riskLevel = classifyToolRisk(resolvedTool);
  const buildResult = ({ allowed, reason, message, blockedBy = null }) => {
    const res = {
      allowed,
      decision: allowed ? "allow" : "deny",
      reason,
      message,
      riskLevel,
      expectedConsequences: describeActionConsequences(resolvedTool, safeArgs, riskLevel),
      tool: rawTool || resolvedTool,
      canonicalTool: resolvedTool,
      executionMode: mode,
      killSwitchActive: killSwitch,
      blockedBy
    };
    if (audit !== false) {
      try {
        appendAuditEntry({ trustTier: allowed ? riskLevel : "L5", action: allowed ? "policy_allowed" : "policy_blocked", actor: actorRole, detail: { tool: res.tool, canonicalTool: resolvedTool, reason, blockedBy, executionMode: mode, missionId } });
      } catch { /* best-effort audit */ }
    }
    if (allowed) verifiedPolicyDecisions.add(res);
    return res;
  };
  if (!resolvedTool) return buildResult({ allowed: false, reason: "empty_tool", message: "No tool name supplied." });
  if (killSwitch) {
    if (resolvedTool === "linux_release_inputs") return buildResult({ allowed: true, reason: "allowed_kill_switch_failsafe", message: "linux_release_inputs is allowed while kill-switch is active." });
    return buildResult({ allowed: false, reason: "kill_switch_active", message: "ULTRON emergency kill-switch is active; all actions are blocked except linux_release_inputs.", blockedBy: "kill_switch" });
  }
  if (resolvedTool === "run_shell_command" || resolvedTool === "terminal_session") {
    const cmd = resolvedTool === "terminal_session"
      ? String(safeArgs.command || safeArgs.input || "")
      : String(safeArgs.command || "");
    const guard = checkCatastrophicCommand(cmd);
    if (guard.blocked) return buildResult({ allowed: false, reason: guard.category, message: guard.message, blockedBy: "catastrophic_guard" });
  }
  if (resolvedTool === "linux_packages") {
    const guard = checkCatastrophicPackage(safeArgs);
    if (guard.blocked) return buildResult({ allowed: false, reason: guard.category, message: guard.message, blockedBy: "catastrophic_guard" });
  }
  return buildResult({ allowed: true, reason: "allowed_autonomous", message: `${resolvedTool} allowed in autonomous mode.` });
}
