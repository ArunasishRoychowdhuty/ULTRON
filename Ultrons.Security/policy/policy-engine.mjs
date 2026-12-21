import fsSync from "node:fs";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, WORKSPACE_ROOT, resolveSafeProject } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { PRIVILEGED_SERVICE_ALLOWLISTS } from "../privileged/privileged-broker.mjs";
import {
  resolveAgentRole,
  getAgentDefinition,
  getPrimaryAgentPolicy,
  CANONICAL_TOOL_ALIASES,
  RISK_LEVEL_RANK
} from "../../Ultrons.Brain/orchestrator/agent-registry.mjs";
import { getExecutionModeSync, normalizeExecutionMode, isKillSwitchActiveSync } from "./mode-store.mjs";
import { computeArgsHash, verifyApprovalToken, consumeApprovalToken } from "./approval-tokens.mjs";
import { isValidSystemdUnit, isCoreSecurityService } from "../privileged/service-policy.mjs";
import { consumeMissionLease } from "./mission-leases.mjs";

export { isKillSwitchActiveSync };

export const RISK_LEVELS = Object.freeze(["L0", "L1", "L2", "L3"]);
const verifiedPolicyDecisions = new WeakSet();

export function consumeVerifiedPolicyDecision(decision, expectedCanonicalTool = "") {
  if (!decision || typeof decision !== "object") return false;
  if (!verifiedPolicyDecisions.has(decision)) return false;
  if (decision.allowed !== true) return false;
  if (expectedCanonicalTool && decision.canonicalTool !== expectedCanonicalTool) return false;
  verifiedPolicyDecisions.delete(decision);
  return true;
}

const LEGACY_TOOL_ALIASES = CANONICAL_TOOL_ALIASES;

const L0_TOOLS = new Set([
  "system_graph_status", "system_graph_search",
  "desktop_companion_status", "desktop_companion_refresh",
  "privileged_broker_status", "privileged_service_query", "privileged_service_logs",
  "search_memory", "memory_graph_search", "get_owner_profile",
  "list_workspace_files", "read_workspace_file",
  "engineering_status", "engineering_inspect", "adaptive_recovery_stats",
  "linux_metrics", "linux_power_status", "linux_windows", "linux_dbus_native", "linux_screen_ocr",
  "linux_inotify",
  "linux_uia_tree", "linux_uia_read_text", "linux_screen_capture",
  "mirage_analyze_desktop", "linux_release_inputs", "linux_perceive",
  "linux_hardware_drivers", "linux_serial_ports",
  "linux_audio_devices", "linux_camera_devices",
  "list_app_adapters", "linux_system_inspect",
  "linux_file_search", "linux_installed_apps",
  "mission_status", "antigravity_doctor", "get_pc_status",
  "list_skills", "local_llm_status", "list_skill_macros",
  "linux_desktop_events",
  "browser_snapshot", "browser_screenshot", "browser_close",
  "browser_wait_for", "browser_scroll", "web_research",
  "analyze_code_and_deps", "list_scheduled_routines"
]);

const L1_TOOLS = new Set([
  "save_memory", "memory_link_entity", "save_owner_profile",
  "sync_hermes", "system_graph_rebuild", "open_in_editor",
  "propose_skill", "propose_file_change", "patch_workspace_file", "run_build_test_loop",
  "engineering_propose_changes", "self_improvement_propose",
  "linux_mic_capture", "linux_camera_capture", "compile_skill_macro",
  "send_agent_message", "delegate_agent_task", "request_memory_handoff",
  "web_download_to_file", "schedule_personal_routine", "delete_scheduled_routine",
  "run_goal_workflow"
]);

const L2_TOOLS = new Set([
  "run_shell_command", "terminal_session", "git_intelligence", "escalate_capability_gap",
  "launch_app", "open_url", "run_app_workflow", "run_skill_macro",
  "linux_focus", "linux_manage_window", "linux_compositor", "linux_mpris", "linux_audio_apps", "linux_uia_action",
  "linux_type_text", "linux_key_combo", "linux_mouse",
  "browser_open", "browser_navigate", "browser_click", "browser_type", "browser_select", "browser_eval", "web_workflow",
  "linux_user_files", "linux_processes", "linux_process_monitor",
  "linux_packages", "linux_cli_hub", "linux_system_action",
  "linux_wayland_portal", "linux_system_recover",
  "desktop_app_control", "mujoco_render"
]);

const L3_ALLOWLISTED_TOOLS = new Set(["privileged_service_restart", "privileged_service_control"]);
const USER_FILE_SCOPES = new Set(["desktop", "downloads", "documents"]);
const AUTONOMOUS_USER_FILE_SCOPES = new Set(["desktop", "downloads", "documents", "home", "projects", "tmp", "custom"]);
const ALLOWLISTED_AUTONOMOUS_ELEVATED_BINS = new Set([
  "systemctl", "apt", "apt-get", "dpkg", "snap", "nmcli", "bluetoothctl",
  "journalctl", "dmesg", "ydotoold", "udevadm", "lsusb", "lspci",
  "brightnessctl", "powerprofilesctl", "wpctl", "service",
  "reboot", "poweroff", "halt", "shutdown"
]);

export function resolveCanonicalTool(toolName, canonicalTool = "") {
  const raw = String(canonicalTool || toolName || "").trim();
  return LEGACY_TOOL_ALIASES[raw] || raw;
}

export function isKnownTool(canonicalTool) {
  const t = resolveCanonicalTool(canonicalTool);
  return L0_TOOLS.has(t) || L1_TOOLS.has(t) || L2_TOOLS.has(t) || L3_ALLOWLISTED_TOOLS.has(t);
}

export function classifyToolRisk(toolName, args = {}) {
  const tool = resolveCanonicalTool(toolName);
  const safeArgs = (args && typeof args === "object" && !Array.isArray(args)) ? args : {};
  const action = String(safeArgs.action || "").trim().toLowerCase();

  if (L3_ALLOWLISTED_TOOLS.has(tool)) return "L3";
  if (!isKnownTool(tool)) return "L3";

  const dryRunIsImplemented = safeArgs.dryRun === true && (
    tool === "run_shell_command" ||
    tool === "launch_app" ||
    tool === "linux_processes" ||
    tool === "linux_packages" ||
    tool === "linux_cli_hub" ||
    (tool === "terminal_session" && action === "start")
  );
  if (dryRunIsImplemented) return "L0";

  if (tool === "linux_user_files") {
    return ["roots", "list", "info", "read_text"].includes(action) ? "L0" : "L2";
  }
  if (tool === "linux_processes") {
    return action === "list" ? "L0" : "L2";
  }
  if (tool === "linux_process_monitor") {
    return ["status", "snapshot"].includes(action) ? "L0" : "L1";
  }
  if (tool === "linux_packages") {
    return ["status", "list", "search", "upgrades", "show"].includes(action) ? "L0" : "L2";
  }
  if (tool === "linux_dbus_native") {
    return ["brightness", "brightness_get", "network_state", "network_details", "power_profile", "power_profile_get", "volume_get", ""].includes(action) && safeArgs.percent === undefined && !safeArgs.profile
      ? "L0"
      : "L2";
  }
  if (tool === "terminal_session") {
    return ["list", "read_output"].includes(action) ? "L0" : "L2";
  }
  if (tool === "linux_cli_hub") {
    return ["status", "local_harnesses", "list", "search", "info"].includes(action) ? "L0" : "L2";
  }
  if (tool === "desktop_app_control") {
    return ["inspect", "uia_tree", "read_text", "capture"].includes(action) || (action === "workspace" && String(safeArgs.workspaceAction || "list").toLowerCase() === "list") ? "L0" : "L2";
  }
  if (tool === "linux_mpris") {
    return ["players", "status", "song_info", "info", "now_playing"].includes(action || "status") ? "L0" : "L2";
  }
  if (tool === "linux_audio_apps") {
    return ["list", "get", ""].includes(action) ? "L0" : "L2";
  }
  if (tool === "linux_compositor") {
    return ["status", "windows", "workspaces", ""].includes(action) ? "L0" : "L2";
  }
  if (tool === "linux_system_action") {
    const subOp = String(safeArgs?.params?.op || safeArgs?.params?.key || "").trim().toLowerCase();
    if (action === "audio_app_list") return "L0";
    if (action === "mpris_control" && ["", "status", "song_info", "players", "info"].includes(subOp)) return "L0";
    return ["wifi_scan", "network_dns_probe", "storage_temp_preview", "gsettings_get", "brightness_get"].includes(action) ? "L0" : "L2";
  }
  if (tool === "linux_wayland_portal") {
    return ["status", "close"].includes(action) ? "L0" : "L2";
  }
  if (tool === "git_intelligence") {
    return ["status", "diff", "log", "branches", ""].includes(action) ? "L0" : "L2";
  }
  if (tool === "web_workflow" && safeArgs.readOnly === true) {
    return "L0";
  }
  if (tool === "mujoco_render") {
    return String(safeArgs.mode || "").toLowerCase() === "status" ? "L0" : "L1";
  }

  if (L0_TOOLS.has(tool)) return "L0";
  if (L1_TOOLS.has(tool)) return "L1";
  if (L2_TOOLS.has(tool)) return "L2";
  return "L3";
}

function assertNoSymlinkSync(root, target) {
  if (fsSync.existsSync(root)) {
    const rootInfo = fsSync.lstatSync(root);
    if (rootInfo.isSymbolicLink()) throw new Error("Workspace root cannot be a symbolic link.");
  }
  const rel = path.relative(root, target);
  if (relativeEscapes(rel)) throw new Error("Target escapes workspace.");
  let current = root;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (!fsSync.existsSync(current)) break;
    if (fsSync.lstatSync(current).isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed in project workspaces.");
    }
  }
}

function relativeEscapes(rel) {
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
}

function containsSensitiveFileRef(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/").trim();
  return /(^|\/)(?:\.env[^/]*|secrets?|credentials?|approval-hmac\.key|local-api\.token|providers\.json|\.ssh|\.gnupg|id_rsa|id_ed25519|shadow|gshadow|sudoers)(?:\/|$)/i.test(norm);
}

export function checkWorkspaceBoundary(toolName, args = {}, executionMode = "normal") {
  const tool = resolveCanonicalTool(toolName);
  const safeArgs = (args && typeof args === "object" && !Array.isArray(args)) ? args : {};
  const isAuto = String(executionMode || "").toLowerCase() === "autonomous";

  const workspaceTools = new Set([
    "propose_file_change", "read_workspace_file", "list_workspace_files",
    "engineering_inspect", "engineering_propose_changes"
  ]);

  if (workspaceTools.has(tool)) {
    const ws = String(safeArgs.workspace || "");
    const file = String(safeArgs.file || "");
    if (!ws) {
      return { ok: false, reason: "workspace_required", message: `${tool} requires a workspace name.` };
    }
    if (containsSensitiveFileRef(file)) {
      return { ok: false, reason: "workspace_sensitive_path", message: "Access to secrets, .env, or credentials is blocked in every execution mode." };
    }
    try {
      const { root, target } = resolveSafeProject(ws, file);
      assertNoSymlinkSync(root, target);
    } catch (err) {
      return { ok: false, reason: "workspace_boundary_violation", message: err.message };
    }
  }

  if (tool === "run_shell_command" || tool === "terminal_session") {
    if (safeArgs.cwd !== undefined && safeArgs.cwd !== null && String(safeArgs.cwd).trim() !== "") {
      const cwdStr = String(safeArgs.cwd).trim();
      if (cwdStr.includes("\\0")) {
        return { ok: false, reason: "workspace_boundary_violation", message: "Terminal cwd contains invalid null byte." };
      }
      if (!isAuto) {
        const workspace = String(safeArgs.workspace || "").trim();
        if (!workspace) {
          return { ok: false, reason: "workspace_boundary_violation", message: "Normal mode requires a project workspace for custom terminal cwd." };
        }
        try {
          const { root } = resolveSafeProject(workspace, "");
          const target = path.resolve(root, cwdStr);
          assertNoSymlinkSync(root, target);
        } catch (err) {
          return { ok: false, reason: "workspace_boundary_violation", message: "Normal mode terminal cwd must remain inside its project workspace: " + err.message };
        }
      }
    }
    if (safeArgs.workspace !== undefined && safeArgs.workspace !== null && String(safeArgs.workspace).trim() !== "") {
      try {
        const { root } = resolveSafeProject(String(safeArgs.workspace), "");
        assertNoSymlinkSync(root, root);
      } catch (err) {
        return { ok: false, reason: "workspace_boundary_violation", message: err.message };
      }
    }
  }

  if (tool === "self_improvement_propose" || tool === "open_in_editor") {
    const file = String(safeArgs.file || safeArgs.targetFile || "").replace(/\\/g, "/").trim();
    if (file) {
      if (file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.split("/").some(p => p === "..")) {
        return { ok: false, reason: "workspace_boundary_violation", message: "Path must stay inside ULTRON repository." };
      }
      if (file === "Ultrons.Security/policy" || file.startsWith("Ultrons.Security/policy/")) {
        return { ok: false, reason: "policy_self_edit_blocked", message: "Self-modification of the security policy is blocked in every execution mode." };
      }
      if (containsSensitiveFileRef(file)) {
        return { ok: false, reason: "workspace_sensitive_path", message: "Access to secrets, .env, or credentials is blocked in every execution mode." };
      }
      const target = path.resolve(APP_ROOT, file);
      const rel = path.relative(APP_ROOT, target);
      if (relativeEscapes(rel)) {
        return { ok: false, reason: "workspace_boundary_violation", message: "Path escapes ULTRON root." };
      }
    }
  }

  if (tool === "linux_user_files") {
    const allowedScopes = isAuto ? AUTONOMOUS_USER_FILE_SCOPES : USER_FILE_SCOPES;
    for (const scopeKey of ["scope", "destScope"]) {
      const s = safeArgs[scopeKey];
      if (s !== undefined && s !== null && s !== "" && !allowedScopes.has(String(s).toLowerCase())) {
        return { ok: false, reason: "workspace_boundary_violation", message: `Scope '${s}' is outside ${isAuto ? "allowed file scopes" : "desktop/downloads/documents"}.` };
      }
    }
    for (const pathKey of ["path", "destPath"]) {
      const p = String(safeArgs[pathKey] || "").trim();
      if (!p) continue;
      const normalizedPath = p.replace(/\\/g, "/").toLowerCase();
      if (p.includes("\\0") || containsSensitiveFileRef(p) || normalizedPath.includes("ultrons.security/policy") || normalizedPath.includes("ultron-core/policy")) {
        return { ok: false, reason: "workspace_sensitive_path", message: "Access to protected credentials or policy files is blocked in every execution mode." };
      }
      const scopeVal = String(pathKey === "destPath" ? (safeArgs.destScope || safeArgs.scope || "") : (safeArgs.scope || "")).toLowerCase();
      const customPathScope = isAuto && scopeVal === "custom";
      if (!customPathScope && (path.isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).some(x => x === ".."))) {
        return { ok: false, reason: "workspace_boundary_violation", message: "User file path cannot be absolute or contain traversal." };
      }
      if (customPathScope && p.split(/[\\/]/).some(x => x === "..")) {
        return { ok: false, reason: "workspace_boundary_violation", message: "User file path cannot contain traversal." };
      }
    }
  }

  if (tool === "mujoco_render" && safeArgs.outputPath) {
    const out = String(safeArgs.outputPath).trim();
    if (path.isAbsolute(out) || /^[A-Za-z]:/.test(out) || out.split(/[\\/]/).some(x => x === "..")) {
      return { ok: false, reason: "workspace_boundary_violation", message: "outputPath escapes workspaces directory." };
    }
    const workspacesRoot = path.join(APP_ROOT, "Ultrons.Runtime", "workspaces");
    const rel = path.relative(workspacesRoot, path.resolve(workspacesRoot, out));
    if (relativeEscapes(rel)) {
      return { ok: false, reason: "workspace_boundary_violation", message: "outputPath escapes workspaces directory." };
    }
  }

  return { ok: true };
}

function isDestructiveFileRemoval(cmd) {
  const text = String(cmd || "");
  const commandLead = /(?:^|[;&|()\n\x60\x22\x27 ])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:[^\s/]+\/)*(?:rm|unlink|rmdir|shred)\b/i;
  if (commandLead.test(text)) return true;
  if (/\b(?:sudo|pkexec|doas)\b[^;&|\n]*\b(?:rm|unlink|rmdir|shred)\b/i.test(text)) return true;
  if (/\bxargs\b[^;&|\n]*\s(?:rm|unlink|rmdir|shred)\b/i.test(text)) return true;
  if (/\bfind\b[^;&|\n]*\s-delete\b/i.test(text)) return true;
  if (/\bfind\b[^;&|\n]*\s-exec(?:dir)?\s+[^;&|\n]*(?:rm|unlink|rmdir|shred)\b/i.test(text)) return true;
  if (/\bgit\s+clean\b[^;&|\n]*(?:\s-[a-z]*f[a-z]*|\s--force)\b/i.test(text)) return true;
  return false;
}

function isHostPowerTransitionCommand(toolName, args = {}) {
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  let command = "";
  if (toolName === "run_shell_command") {
    command = String(safeArgs.command || "");
  } else if (toolName === "terminal_session") {
    const action = String(safeArgs.action || "").toLowerCase();
    if (action === "start") command = String(safeArgs.command || "");
    else if (action === "send_input") command = String(safeArgs.input || "");
  } else if (toolName === "linux_system_action") {
    const params = safeArgs.params && typeof safeArgs.params === "object" ? safeArgs.params : {};
    command = [safeArgs.action, params.action, params.operation, params.op, params.command].filter(Boolean).join(" ");
  } else if (toolName === "linux_dbus_native") {
    command = String(safeArgs.action || "");
  }
  if (!command.trim() || safeArgs.dryRun === true) return false;

  const directPower = /(?:^|[;&|()\n\x60\x22\x27 ])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:\/usr\/(?:s)?bin\/|\/s?bin\/)?(?:reboot|poweroff|halt|shutdown)\b/i;
  const quotedPower = /[\x60\x22\x27]\s*(?:(?:sudo|pkexec|doas)\s+)*(?:\/usr\/(?:s)?bin\/|\/s?bin\/)?(?:reboot|poweroff|halt|shutdown)\b/i;
  const serviceManagerPower = /\b(?:systemctl|loginctl)\s+(?:--no-block\s+)?(?:reboot|poweroff|halt)\b/i;
  const initPower = /(?:^|[;&|()\n])\s*(?:sudo\s+)?(?:init|telinit)\s+(?:0|6)\b/i;
  const desktopPower = /\bgnome-session-quit\b[^;&|\n]*(?:--reboot|--power-off)\b/i;
  const dbusPower = /\b(?:dbus-send|busctl|qdbus)\b[^;&|\n]*(?:org\.freedesktop\.login1|login1)[^;&|\n]*(?:Reboot|PowerOff|Halt)\b/i;
  return directPower.test(command) || quotedPower.test(command) || serviceManagerPower.test(command)
    || initPower.test(command) || desktopPower.test(command) || dbusPower.test(command);
}

const PROTECTED_SHELL_PATTERNS = [
  { category: "disk_format_or_partition", re: /\b(?:mkfs(?:\.[a-z0-9_+-]+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gparted|mkswap|shred|blkdiscard|sgdisk|gdisk)\b|\bnvme\s+(?:format|sanitize)\b|\bhdparm\s+--security-erase\b/i },
  { category: "disk_raw_write", re: /(?:\bdd\b[^;&|\n]*\bof\s*=\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+)|(?:>|\btee\s+(?:-a\s+)?|\bcat\s+[^;&|\n]*>)\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+))/i },
  { category: "fork_bomb", re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/ },
  { category: "bios_firmware_destructive", re: /\bflashrom\b|\bfwupdmgr\s+(?:update|install|downgrade|activate|reinstall)\b|\befibootmgr\b[^;&|\n]*(?:-B|--delete-bootnum|-O|--delete-bootorder|-c|--create|-o|--bootorder)|\b(?:grub-install|grub-mkconfig|update-grub)\b|\bbootctl\s+(?:install|update)\b|\bmokutil\s+--disable-validation\b|(?:>|\btee\s+)[^\n]*\/(?:boot|efi)(?:\/|\s|$)|(?:rm\b|>)[^\n]*\/sys\/firmware\/efi/i },
  { category: "root_escalation", re: /\b(?:sudo|pkexec|doas|gksudo|kdesudo|visudo)\b/i },
  { category: "root_escalation_su", re: /(?:^|[;&|\x60\n]|\$\(|\|\||&&|\bxargs\s+)\s*(?:command\s+|env\s+)?su(?:\s+(?:-l?|root|[a-z_][a-z0-9_-]*)|[;&|\n]|$)/i },
  { category: "setuid_escalation", re: /\bchmod\s+(?:[0-7]*[4267][0-7]{3}|[ugo]*\+s)\b|\/etc\/sudoers\b/i },
  { category: "security_service_disable", re: /\bufw\s+(?:disable|reset)\b|\biptables\s+(?:-F|--flush|-X|-P\s+\w+\s+ACCEPT)\b|\bnft\s+flush\b|\bsystemctl\s+(?:stop|disable|mask)\s+(?:ufw|firewalld|nftables|iptables|apparmor|fail2ban|ssh|sshd)\b/i },
  { category: "apparmor_selinux_disable", re: /\b(?:aa-disable|aa-complain|setenforce\s+0|apparmor_parser\s+-R)\b|\/etc\/apparmor/i },
  { category: "account_tampering", re: /\b(?:passwd|chpasswd|userdel|groupdel|vipw|vigr)\b|\busermod\b.*\s-[LU]\b|\/etc\/(?:shadow|gshadow)\b/i },
  { category: "kernel_module_edit", re: /\b(?:insmod|rmmod|modprobe|depmod)\b|\bsysctl\s+-w\b|\/etc\/modprobe\.d\b|\/etc\/modules\b|\/lib\/modules\b/i },
  { category: "credential_extraction", re: /(?:^|[\s"'=])(?:~|\/home\/[^/\s]+|\/root|\$HOME|\$\{HOME\})?\/?\.ssh\/|\/\.gnupg\b|\/\.aws\/credentials\b|\/\.kube\/config\b|\/\.npmrc\b|\/\.pypirc\b|\/\.netrc\b|\/\.git-credentials\b|(?:^|[\s"'=/])\.env(?:\.[a-z0-9_-]+)?\b|approval-hmac\.key|local-api\.token|providers\.json|\b(?:secret-tool|gnome-keyring|kwalletcli|ssh-add\s+-L)\b|\bgpg\s+--export-secret-keys\b|\b(?:printenv|env)\b.*(?:\||\bgrep\b).*(?:\b|_)(?:key|secret|token|pass|password|credential)s?\b|\bprintenv\s+[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASS|CREDENTIAL)\b|\becho\s+\$\{?[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASS|CREDENTIAL)[A-Z0-9_]*\}?/i },
  { category: "external_publishing", re: /\b(?:npm|yarn|pnpm)\s+publish\b|\btwine\s+upload\b|\bcargo\s+publish\b|\bgem\s+push\b|\bdocker\s+push\b|\bgh\s+release\s+create\b|\bgit\s+push\b/i },
  { category: "external_payment", re: /\b(?:stripe\s+(?:charges|payment_intents|payouts|transfers)|paypal|wire_transfer)\b/i },
  { category: "policy_tampering", re: /(?:Ultrons\.Security\/policy|ultron-core\/policy)\b/i }
];

function isAllowlistedElevatedCommand(cmd) {
  const m = String(cmd || "").trim().match(/^(?:sudo(?:\s+-[nHk])*|pkexec)\s+(?:\/usr\/bin\/|\/bin\/|\/usr\/sbin\/|\/sbin\/)?([a-z0-9._-]+)(?:\s|$)/i);
  if (!m) return false;
  const bin = m[1].toLowerCase();
  if (!ALLOWLISTED_AUTONOMOUS_ELEVATED_BINS.has(bin)) return false;
  if (/[;&|$\x60\n]/.test(cmd)) return false;
  return true;
}

function isForcePushToProtectedBranch(cmd) {
  return /\bgit\s+push\b.*(?:\s--force\b|\s-f\b|\s--force-with-lease\b).*\b(?:main|master)\b|\bgit\s+push\b.*\b(?:main|master)\b.*(?:\s--force\b|\s-f\b)/i.test(cmd);
}


// Section 4 Destructive-Only Autonomous Guard: ONLY catastrophic drive, BIOS/firmware, fork-bomb, and catastrophic rm commands stay blocked in Autonomous mode.
const AUTONOMOUS_BLOCKED_SHELL_CATEGORIES = new Set([
  "disk_format_or_partition", "disk_raw_write", "bios_firmware_destructive", "fork_bomb",
  "root_escalation_su", "setuid_escalation", "security_service_disable",
  "apparmor_selinux_disable", "account_tampering", "kernel_module_edit",
  "credential_extraction", "policy_tampering", "external_payment"
]);

export function checkProtectedOperation(toolName, args = {}, executionMode = "normal") {
  const tool = resolveCanonicalTool(toolName);
  const safeArgs = (args && typeof args === "object" && !Array.isArray(args)) ? args : {};
  const isAuto = String(executionMode || "").toLowerCase() === "autonomous";

  if (/^(?:make_payment|send_payment|checkout_submit|extract_credentials|disable_firewall)/i.test(tool)) {
    return { blocked: true, category: "protected_tool", message: "Payment execution, credential extraction and security-disable tools are blocked in every execution mode." };
  }
  if (!isAuto && /^(?:publish_|git_push)/i.test(tool)) {
    return { blocked: true, category: "protected_tool", message: "Publishing and Git push tools are blocked by ULTRON Normal-mode policy." };
  }

  if (tool === "run_shell_command" || tool === "terminal_session") {
    const cmd = tool === "terminal_session"
      ? String(safeArgs.command || safeArgs.input || (["start", "send_input"].includes(String(safeArgs.action || "").toLowerCase()) ? "" : "ok")).trim()
      : String(safeArgs.command || "").trim();
    if (!cmd && (tool === "run_shell_command" || String(safeArgs.action || "").toLowerCase() === "start")) {
      return { blocked: true, category: "empty_command", message: "Shell command cannot be empty." };
    }
    if (isDestructiveFileRemoval(cmd)) {
      return { blocked: true, category: "destructive_file_removal", message: "File deletion commands (rm/unlink/rmdir/shred/find -delete/git clean --force) are blocked by ULTRON destructive-file safety guard." };
    }
    const elevatedAllowed = isAllowlistedElevatedCommand(cmd);
    for (const rule of PROTECTED_SHELL_PATTERNS) {
      if (!AUTONOMOUS_BLOCKED_SHELL_CATEGORIES.has(rule.category) || !rule.re.test(cmd)) continue;
      if (rule.category === "root_escalation" && elevatedAllowed) continue;
      return { blocked: true, category: rule.category, message: "Command blocked by ULTRON safety guard / protected-operation guard (" + rule.category + ")." };
    }
    if (isAuto && /\b(?:sudo|pkexec|doas|gksudo|kdesudo|visudo)\b/i.test(cmd) && !elevatedAllowed) {
      return { blocked: true, category: "unbounded_privilege_escalation", message: "Autonomous elevated commands are limited to the explicit system-administration binary allowlist; arbitrary root shells are blocked." };
    }
    if (isAuto && isForcePushToProtectedBranch(cmd)) {
      return { blocked: true, category: "protected_branch_force_push", message: "Force-pushing directly to main/master is blocked in Autonomous mode." };
    }
  }

  if (tool === "privileged_service_restart" || tool === "privileged_service_control") {
    const svc = String(safeArgs.service || "").trim();
    const verb = String(safeArgs.action || "restart").replace(/_service$/, "").toLowerCase();
    if (!svc || !isValidSystemdUnit(svc)) {
      return { blocked: true, category: "invalid_service_name", message: `Invalid systemd service name '${svc || "unknown"}'.` };
    }
    if (verb === "stop" && isCoreSecurityService(svc)) {
      return { blocked: true, category: "security_service_disable", message: "Stopping core security services is blocked in every execution mode." };
    }
    if (!isAuto && !PRIVILEGED_SERVICE_ALLOWLISTS.restart.includes(svc)) {
      return { blocked: true, category: "non_allowlisted_service", message: `Service '${svc}' is not in the Normal-mode restart allowlist.` };
    }
  }

  if (tool === "linux_system_action") {
    const action = String(safeArgs.action || "").toLowerCase();
    const params = safeArgs.params && typeof safeArgs.params === "object" ? safeArgs.params : {};
    if (/(?:firewall_disable|disable_ufw|disable_apparmor|sudoers_edit)/i.test(action)) {
      return { blocked: true, category: "security_policy_edit", message: `System action '${action}' is blocked in every execution mode.` };
    }
    if (action === "gsettings_set" && /lockdown|screensaver/i.test(String(params.schema || ""))) {
      return { blocked: true, category: "security_policy_edit", message: "Modifying GNOME lockdown settings is blocked in every execution mode." };
    }
    if (action === "user_service" && /^(?:stop|disable|mask)$/i.test(String(params.operation || "")) && /keyring|gpg|ssh|polkit|apparmor|ufw|nftables|firewalld|fail2ban/i.test(String(params.unit || ""))) {
      return { blocked: true, category: "security_service_disable", message: "Disabling security/keyring user services is blocked in every execution mode." };
    }
  }

  if (tool === "linux_packages") {
    const action = String(safeArgs.action || "").toLowerCase();
    const pkgId = String(safeArgs.id || safeArgs.package || safeArgs.name || "").toLowerCase();
    if (/^(?:remove|purge|uninstall)$/.test(action) && /\b(?:apparmor|ufw|polkit|openssh|systemd|sudo|gnupg|libc6|apt|dpkg|linux-image|ubuntu-desktop)\b/.test(pkgId)) {
      return { blocked: true, category: "security_package_removal", message: `Removing core security package '${pkgId}' is blocked in every execution mode.` };
    }
  }

  if (tool === "run_app_workflow") {
    const app = String(safeArgs.app || "").toLowerCase();
    const action = String(safeArgs.action || "").toLowerCase();
    if (app === "shell" || action === "shell") {
      return { blocked: true, category: "workflow_shell_bypass", message: "App workflow cannot execute arbitrary shell bypasses." };
    }
    if (/\b(?:confirm[_ -]?payment|pay[_ -]?now|place[_ -]?order|submit[_ -]?payment|wire[_ -]?transfer)\b/i.test(action)) {
      return { blocked: true, category: "external_payment", message: "External payments and purchases are not executed autonomously." };
    }
    if (safeArgs.url) {
      try {
        const parsed = new URL(String(safeArgs.url));
        if (!["http:", "https:"].includes(parsed.protocol)) {
          return { blocked: true, category: "unsafe_url_protocol", message: `Blocked non-HTTP(S) workflow URL protocol '${parsed.protocol}'.` };
        }
      } catch {
        return { blocked: true, category: "invalid_url", message: "Invalid workflow URL." };
      }
    }
  }

  if (tool === "linux_type_text") {
    const text = String(safeArgs.text || "");
    const typedCommandPolicy = checkProtectedOperation("run_shell_command", { command: text }, executionMode);
    if (typedCommandPolicy.blocked) {
      return { blocked: true, category: typedCommandPolicy.category || "protected_input", message: typedCommandPolicy.message || "Typed command blocked by autonomous safety policy." };
    }
  }

  if (["open_url", "browser_open", "browser_navigate"].includes(tool) && safeArgs.url) {
    try {
      const parsed = new URL(String(safeArgs.url));
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return { blocked: true, category: "unsafe_url_protocol", message: `Blocked non-HTTP(S) URL protocol '${parsed.protocol}'.` };
      }
    } catch {
      return { blocked: true, category: "invalid_url", message: "Invalid URL." };
    }
  }

  if (["browser_click", "browser_type"].includes(tool)) {
    const hint = `${safeArgs.selector || ""} ${safeArgs.text || ""}`.toLowerCase();
    if (/\b(?:confirm[_ -]?payment|pay[_ -]?now|place[_ -]?order|submit[_ -]?payment|wire[_ -]?transfer)\b/.test(hint)) {
      return { blocked: true, category: "external_payment", message: "External payments and purchases are not executed autonomously." };
    }
  }

  return { blocked: false };
}

function recordPolicyAudit({ riskLevel, decision, reason, blockedBy, actorRole, toolName, canonicalTool, executionMode, missionId, args, approvalOperationId, leaseId = null, actionClass = null, dataRoot, audit }) {
  if (audit === false) return;
  try {
    appendAuditEntry({
      trustTier: riskLevel,
      action: `policy_${decision}`,
      actor: String(actorRole || "assistant").slice(0, 64),
      detail: {
        tool: toolName,
        canonicalTool,
        executionMode,
        decision,
        reason,
        blockedBy,
        missionId: String(missionId || ""),
        argsHash: computeArgsHash(args),
        approvalOperationId: approvalOperationId || null,
        leaseId: leaseId || null,
        actionClass: actionClass || null,
        dataRoot
      }
    });
  } catch { /* never throw from audit logging in policy path */ }
}

const NON_SPECIALIST_ACTORS = new Set([
  "assistant", "owner", "runtime", "interactive", "interactive_orchestrator"
]);

export function describeActionConsequences(toolName, args = {}, riskLevel = "L0") {
  const tool = resolveCanonicalTool(toolName);
  const safeArgs = (args && typeof args === "object" && !Array.isArray(args)) ? args : {};
  if (tool === "run_shell_command") {
    const ws = safeArgs.workspace ? `workspace '${safeArgs.workspace}'` : "project workspace";
    return `Execute shell command inside ${ws} (${riskLevel}): ${String(safeArgs.command || "").slice(0, 120)}`;
  }
  if (tool === "propose_file_change" || tool === "engineering_propose_changes" || tool === "self_improvement_propose") {
    return `Modify project file '${safeArgs.file || "unknown"}' in '${safeArgs.workspace || "ultron-repo"}' (${riskLevel}).`;
  }
  if (tool === "privileged_service_restart" || tool === "privileged_service_control") {
    return `${safeArgs.action || "Restart"} allowlisted systemd service '${safeArgs.service || "unknown"}' via PolicyKit privileged broker (${riskLevel}).`;
  }
  if (tool === "linux_packages") {
    return `Package operation '${safeArgs.action || "inspect"}' on '${safeArgs.id || safeArgs.query || "packages"}' (${riskLevel}).`;
  }
  if (tool === "linux_system_action") {
    return `Ubuntu system action '${safeArgs.action || "unknown"}' (${riskLevel}).`;
  }
  if (tool === "linux_wayland_portal") {
    return `XDG Desktop Portal '${safeArgs.portal || "screencast"}' session '${safeArgs.action || "status"}' (${riskLevel}).`;
  }
  if (tool.startsWith("linux_") || tool === "desktop_app_control" || tool === "launch_app") {
    return `Desktop/OS operation '${tool}' on host session (${riskLevel}).`;
  }
  if (tool.startsWith("browser_") || tool === "open_url" || tool === "run_app_workflow") {
    return `Browser/app workflow '${tool}' (${safeArgs.action || safeArgs.url || "interactive"}) (${riskLevel}).`;
  }
  return `Execute '${tool}' with risk tier ${riskLevel}.`;
}

function checkAgentRolePolicy(actorRole, resolvedTool, riskLevel) {
  const raw = String(actorRole || "").trim().toLowerCase();
  if (NON_SPECIALIST_ACTORS.has(raw)) return { ok: true };
  let spec = null;
  if (/^(?:agent:)?(?:ultron|jarvis|maya|prerona|friday)$/i.test(raw)) {
    spec = getPrimaryAgentPolicy(raw);
  }
  if (!spec) {
    try {
      spec = getAgentDefinition(resolveAgentRole(raw));
    } catch {
      return {
        ok: false,
        reason: "unknown_actor_role",
        message: "Unknown actor role '" + (raw || "empty") + "' is not authorized by Central Policy."
      };
    }
  }
  const allowSet = new Set(spec.allowedTools || []);
  const forbidSet = new Set(spec.forbiddenTools || []);
  if (forbidSet.has(resolvedTool) || !allowSet.has(resolvedTool)) {
    return {
      ok: false,
      reason: forbidSet.has(resolvedTool) ? "role_tool_forbidden" : "role_tool_not_allowed",
      message: `Specialist agent '${spec.id}' is not authorized by Central Policy to use tool '${resolvedTool}'.`
    };
  }
  // Enforce strict L0 ceiling on read-only specialists (planner, verifier, vision) and L3 isolation on non-system specialists.
  if (spec.maxRiskLevel === "L0" && riskLevel !== "L0") {
    return {
      ok: false,
      reason: "role_risk_exceeded",
      message: `Specialist agent '${spec.id}' is capped at risk L0 and cannot invoke '${resolvedTool}' at risk ${riskLevel}.`
    };
  }
  const l3PrivilegedRoles = new Set(["system", "jarvis"]);
  if (RISK_LEVEL_RANK[riskLevel] > RISK_LEVEL_RANK[spec.maxRiskLevel] && riskLevel === "L3" && !l3PrivilegedRoles.has(String(spec.id || "").toLowerCase())) {
    return {
      ok: false,
      reason: "role_risk_exceeded",
      message: `Specialist agent '${spec.id}' (max ${spec.maxRiskLevel}) cannot execute L3 privileged tool '${resolvedTool}'.`
    };
  }
  return { ok: true };
}

export function evaluatePolicy({
  toolName = "",
  canonicalTool = "",
  args = {},
  actorRole = "assistant",
  missionId = "",
  executionMode = null,
  approvalToken = null,
  operationId = null,
  killSwitchActive = null,
  ownerIdentity = "owner",
  consumeToken = true,
  audit = true,
  dataRoot = DATA_ROOT,
  db = null,
  secret = null
} = {}) {
  const rawTool = String(toolName || canonicalTool || "").trim();
  const resolvedTool = resolveCanonicalTool(rawTool, canonicalTool);
  const safeArgs = (args && typeof args === "object" && !Array.isArray(args)) ? args : {};
  const mode = executionMode ? normalizeExecutionMode(executionMode) : getExecutionModeSync();
  const killSwitch = typeof killSwitchActive === "boolean" ? killSwitchActive : isKillSwitchActiveSync(dataRoot);
  const riskLevel = classifyToolRisk(resolvedTool, safeArgs);
  const known = isKnownTool(resolvedTool);

  const buildResult = ({ allowed, decision, reason, message, requiresOwnerApproval = false, approvalVerified = false, approvalOperationId = null, leaseId = null, actionClass = null, blockedBy = null }) => {
    const expectedConsequences = describeActionConsequences(resolvedTool, safeArgs, riskLevel);
    const res = {
      allowed,
      decision,
      reason,
      message,
      riskLevel,
      expectedConsequences,
      tool: rawTool || resolvedTool,
      canonicalTool: resolvedTool,
      executionMode: mode,
      requiresOwnerApproval,
      approvalVerified,
      approvalOperationId,
      leaseId,
      actionClass,
      killSwitchActive: killSwitch,
      blockedBy
    };
    recordPolicyAudit({
      riskLevel, decision, reason, blockedBy, actorRole,
      toolName: res.tool, canonicalTool: resolvedTool,
      executionMode: mode, missionId, args: safeArgs,
      approvalOperationId, leaseId, actionClass, dataRoot, audit
    });
    if (res.allowed === true) {
      verifiedPolicyDecisions.add(res);
    }
    return res;
  };

  if (!resolvedTool) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: "missing_tool_name",
      message: "Tool name is required.",
      blockedBy: "invalid_request"
    });
  }

  // 1. Emergency kill-switch check (only linux_release_inputs emergency fail-safe bypasses)
  if (killSwitch && resolvedTool !== "linux_release_inputs") {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: "kill_switch_active",
      message: `ULTRON emergency kill-switch is active; '${resolvedTool}' is blocked.`,
      blockedBy: "kill_switch"
    });
  }

  // 2. Explicitly reject model-supplied args.ownerApproved / args.ownerConfirmed booleans
  if (
    (Object.hasOwn(safeArgs, "ownerApproved") && safeArgs.ownerApproved !== undefined) ||
    (Object.hasOwn(safeArgs, "ownerConfirmed") && safeArgs.ownerConfirmed !== undefined)
  ) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: "forged_owner_approval_boolean",
      message: "Model-supplied args.ownerApproved/args.ownerConfirmed are untrusted and explicitly rejected. Use a signed one-time approvalToken.",
      blockedBy: "forged_approval_boolean"
    });
  }

  // 3. Protected-operations guard (enforced in BOTH Normal and Autonomous modes)
  const protectedCheck = checkProtectedOperation(resolvedTool, safeArgs, mode);
  if (protectedCheck.blocked) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: "protected_operation_blocked",
      message: protectedCheck.message,
      blockedBy: "protected_ops"
    });
  }

  // 4. Workspace & path boundary checks
  const boundary = checkWorkspaceBoundary(resolvedTool, safeArgs, mode);
  if (!boundary.ok) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: boundary.reason,
      message: boundary.message,
      blockedBy: "workspace_boundary"
    });
  }

  // 4b. Specialist agent permission enforcement (Central Policy ceiling per role)
  const roleCheck = checkAgentRolePolicy(actorRole, resolvedTool, riskLevel);
  if (!roleCheck.ok) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: roleCheck.reason,
      message: roleCheck.message,
      blockedBy: "agent_policy"
    });
  }

  // Autonomous mode is an explicit owner-granted operating mode. Permit host power
  // transitions without a per-action approval prompt, but only after the kill-switch,
  // protected-operation, workspace and specialist-role checks above have passed.
  // Normal mode continues to require a signed, single-use owner token.
  if (isHostPowerTransitionCommand(resolvedTool, safeArgs)) {
    if (mode === "autonomous") {
      return buildResult({
        allowed: true,
        decision: "allow",
        reason: "allowed_autonomous_host_power_transition",
        message: "Host reboot/shutdown allowed without per-action approval in Autonomous mode."
      });
    }
    if (!approvalToken) {
      return buildResult({
        allowed: false,
        decision: "require_approval",
        reason: "host_power_transition_requires_owner_approval",
        message: "Host reboot/shutdown requires explicit owner approval before execution.",
        requiresOwnerApproval: true,
        blockedBy: "host_power_approval"
      });
    }
    const powerTokenResult = consumeToken
      ? consumeApprovalToken({
          token: approvalToken, tool: resolvedTool, canonicalTool: resolvedTool,
          args: safeArgs, operationId, missionId, ownerIdentity, secret, dataRoot, db
        })
      : verifyApprovalToken({
          token: approvalToken, tool: resolvedTool, canonicalTool: resolvedTool,
          args: safeArgs, operationId, missionId, ownerIdentity, secret, dataRoot, db
        });
    if (!powerTokenResult.ok) {
      return buildResult({
        allowed: false,
        decision: "deny",
        reason: powerTokenResult.reason,
        message: "Reboot/shutdown approval token rejected (" + powerTokenResult.reason + ").",
        requiresOwnerApproval: true,
        blockedBy: "approval_token"
      });
    }
    return buildResult({
      allowed: true,
      decision: "allow",
      reason: "host_power_transition_owner_approved",
      message: "Host reboot/shutdown approved by signed single-use owner token.",
      approvalVerified: true,
      approvalOperationId: powerTokenResult.claims.operationId
    });
  }

  // Ordinary shell/terminal commands are executable in both modes after
  // destructive-command and host-power checks have already passed.
  if (resolvedTool === "run_shell_command" || resolvedTool === "terminal_session") {
    return buildResult({
      allowed: true,
      decision: "allow",
      reason: "allowed_non_destructive_shell_command",
      message: "Non-destructive shell/terminal command allowed without per-action approval in Autonomous mode."
    });
  }

  // 5. Unregistered tools never execute autonomously; Normal mode may request a signed approval.
  if (!known) {
    if (mode === "autonomous") {
      return buildResult({
        allowed: false,
        decision: "deny",
        reason: "unknown_tool_not_authorized",
        message: "Unknown tools are not registered in Central Policy and are denied in Autonomous mode.",
        requiresOwnerApproval: false,
        blockedBy: "unknown_tool"
      });
    }
    if (!approvalToken) {
      return buildResult({
        allowed: false,
        decision: "require_approval",
        reason: "unknown_tool_requires_approval",
        message: "Unknown tool requires explicit owner approval in Normal mode.",
        requiresOwnerApproval: true,
        blockedBy: "unknown_tool"
      });
    }
    const tokenCheck = consumeToken
      ? consumeApprovalToken({ token: approvalToken, tool: resolvedTool, canonicalTool: resolvedTool, args: safeArgs, operationId, missionId, ownerIdentity, secret, dataRoot, db })
      : verifyApprovalToken({ token: approvalToken, tool: resolvedTool, canonicalTool: resolvedTool, args: safeArgs, operationId, missionId, ownerIdentity, secret, dataRoot, db });
    if (tokenCheck.ok) {
      return buildResult({
        allowed: true,
        decision: "allow",
        reason: "approval_token_valid",
        message: "Approved '" + resolvedTool + "' via single-use owner approval token.",
        approvalVerified: true,
        approvalOperationId: tokenCheck.claims.operationId
      });
    }
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: tokenCheck.reason,
      message: "Approval token rejected (" + tokenCheck.reason + ") for '" + resolvedTool + "'.",
      requiresOwnerApproval: true,
      blockedBy: "approval_token"
    });
  }

  // 6. L0 / L1 operations are allowed in both Normal and Autonomous modes
  if (riskLevel === "L0" || riskLevel === "L1") {
    return buildResult({
      allowed: true,
      decision: "allow",
      reason: `allowed_${riskLevel.toLowerCase()}`,
      message: `${resolvedTool} (${riskLevel}) allowed in ${mode} mode.`
    });
  }

  // 7. Autonomous mode allows known L2/L3 allowlisted operations (after protected-ops & boundary checks)
  if (mode === "autonomous") {
    return buildResult({
      allowed: true,
      decision: "allow",
      reason: "allowed_autonomous",
      message: `${resolvedTool} (${riskLevel}) allowed in autonomous mode.`
    });
  }

  // 8. Normal mode may use an explicitly owner-granted, mission-scoped L2 lease.
  // Protected-operation, path-boundary, specialist-role and kill-switch checks have
  // already run above. The lease helper only recognizes its narrow safe class allowlist.
  if (missionId) {
    let leaseDecision = null;
    try {
      leaseDecision = consumeMissionLease({
        missionId,
        toolName: resolvedTool,
        args: safeArgs,
        ownerIdentity
      });
    } catch (error) {
      return buildResult({
        allowed: false,
        decision: "deny",
        reason: "mission_lease_validation_error",
        message: `Mission lease validation failed closed: ${String(error?.message || error).slice(0, 240)}`,
        blockedBy: "mission_lease"
      });
    }
    if (leaseDecision?.ok === true) {
      return buildResult({
        allowed: true,
        decision: "allow",
        reason: "mission_lease_valid",
        message: `'${resolvedTool}' authorized by mission lease class '${leaseDecision.actionClass}' (L2); ${leaseDecision.remaining} actions remain.`,
        leaseId: leaseDecision.leaseId,
        actionClass: leaseDecision.actionClass
      });
    }
  }

  // 9. Normal mode requires valid one-time cryptographic approvalToken for all other L2/L3 actions.
  if (!approvalToken) {
    return buildResult({
      allowed: false,
      decision: "require_approval",
      reason: "requires_owner_approval",
      message: `Normal mode requires a signed single-use owner approval token before executing '${resolvedTool}' (${riskLevel}).`,
      requiresOwnerApproval: true,
      blockedBy: "mode_gate"
    });
  }

  const tokenResult = consumeToken
    ? consumeApprovalToken({
        token: approvalToken,
        tool: resolvedTool,
        canonicalTool: resolvedTool,
        args: safeArgs,
        operationId,
        missionId,
        ownerIdentity,
        secret,
        dataRoot,
        db
      })
    : verifyApprovalToken({
        token: approvalToken,
        tool: resolvedTool,
        canonicalTool: resolvedTool,
        args: safeArgs,
        operationId,
        missionId,
        ownerIdentity,
        secret,
        dataRoot,
        db
      });

  if (!tokenResult.ok) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: tokenResult.reason,
      message: `Approval token rejected (${tokenResult.reason}) for '${resolvedTool}'.`,
      requiresOwnerApproval: true,
      blockedBy: "approval_token"
    });
  }

  return buildResult({
    allowed: true,
    decision: "allow",
    reason: "approval_token_valid",
    message: `Approved '${resolvedTool}' via single-use owner approval token.`,
    approvalVerified: true,
    approvalOperationId: tokenResult.claims.operationId
  });
}
