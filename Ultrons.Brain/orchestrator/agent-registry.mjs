import fsSync from "node:fs";
import path from "node:path";
import { AGENT_CONSTITUTION_VERSION } from "./agent-constitution.mjs";

const APP_ROOT = path.resolve(import.meta.dirname, "../..");
export const DEFAULT_AGENTS_DIR = path.join(APP_ROOT, "Ultrons.Agents", "profiles");

export const REQUIRED_AGENT_SECTIONS = Object.freeze([
  "identity",
  "mission",
  "responsibilities",
  "input schema",
  "output schema",
  "available tools",
  "forbidden tools",
  "memory access scope",
  "max risk level",
  "execution budget",
  "timeout",
  "handoff protocol",
  "verification criteria",
  "failure handling",
  "escalation conditions"
]);

export const RISK_LEVEL_RANK = Object.freeze({ L0: 0, L1: 1, L2: 2, L3: 3 });

export const LEGACY_ROLE_ALIASES = Object.freeze({
  linux_agent: "computer",
  windows_agent: "computer",
  researcher: "research",
  engineer: "coding",
  reviewer: "verifier",
  learning: "memory",
  security: "verifier"
});

export const PRIMARY_AGENT_ROLE_MAP = Object.freeze({
  ULTRON: "orchestrator",
  JARVIS: "system",
  MAYA: "web",
  PRERONA: "daily",
  FRIDAY: "coding"
});

export const PRIMARY_AGENT_SPECIALIST_ROLES = Object.freeze({
  ULTRON: Object.freeze(["orchestrator", "planner", "verifier", "recovery"]),
  JARVIS: Object.freeze(["system", "computer"]),
  MAYA: Object.freeze(["web", "research"]),
  PRERONA: Object.freeze(["daily"]),
  FRIDAY: Object.freeze(["coding", "verifier"])
});

export const PRIMARY_AGENT_MEMORY_SCOPES = Object.freeze({
  ULTRON: "agent_ultron",
  JARVIS: "agent_jarvis",
  MAYA: "agent_maya",
  PRERONA: "agent_prerona",
  FRIDAY: "agent_friday"
});

export const ROLE_TO_PRIMARY_AGENT = Object.freeze({
  orchestrator: "ULTRON",
  planner: "ULTRON",
  verifier: "ULTRON",
  recovery: "ULTRON",
  system: "JARVIS",
  computer: "JARVIS",
  linux_agent: "JARVIS",
  windows_agent: "JARVIS",
  vision: "JARVIS",
  web: "MAYA",
  research: "MAYA",
  researcher: "MAYA",
  daily: "PRERONA",
  memory: "ULTRON",
  coding: "FRIDAY",
  engineer: "FRIDAY",
  reviewer: "FRIDAY"
});

export function resolvePrimaryAgentId(agentOrRole) {
  const raw = String(agentOrRole || "").trim().replace(/^agent:/i, "");
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (Object.hasOwn(PRIMARY_AGENT_ROLE_MAP, upper)) return upper;
  const lower = raw.toLowerCase();
  return ROLE_TO_PRIMARY_AGENT[lower] || null;
}

export const LEGACY_ROLE_MAP = LEGACY_ROLE_ALIASES;

export const CANONICAL_TOOL_ALIASES = Object.freeze({
  windows_metrics: "linux_metrics",
  windows_power_status: "linux_power_status",
  windows_list: "linux_windows",
  windows_uia_tree: "linux_uia_tree",
  windows_uia_read_text: "linux_uia_read_text",
  windows_uia_action: "linux_uia_action",
  windows_screen_capture: "linux_screen_capture",
  windows_focus: "linux_focus",
  windows_manage_window: "linux_manage_window",
  windows_type_text: "linux_type_text",
  windows_key_combo: "linux_key_combo",
  windows_mouse: "linux_mouse",
  windows_release_inputs: "linux_release_inputs",
  windows_perceive: "linux_perceive",
  windows_hardware_drivers: "linux_hardware_drivers",
  windows_serial_ports: "linux_serial_ports",
  windows_audio_devices: "linux_audio_devices",
  windows_mic_capture: "linux_mic_capture",
  windows_camera_devices: "linux_camera_devices",
  windows_camera_capture: "linux_camera_capture",
  windows_system_inspect: "linux_system_inspect",
  windows_file_search: "linux_file_search",
  windows_user_files: "linux_user_files",
  windows_installed_apps: "linux_installed_apps",
  windows_processes: "linux_processes",
  windows_process_monitor: "linux_process_monitor",
  windows_winget: "linux_packages",
  windows_cli_hub: "linux_cli_hub",
  windows_system_action: "linux_system_action"
});

const freezeRole = (spec) => Object.freeze({
  ...spec,
  allowedTools: Object.freeze([...spec.allowedTools]),
  forbiddenTools: Object.freeze([...spec.forbiddenTools]),
  executionBudget: Object.freeze({ ...spec.executionBudget })
});

/**
 * Authoritative Central Policy ceilings per canonical role.
 * Central Constitution/Policy ALWAYS overrides AGENT.md declarations.
 */
export const CENTRAL_ROLE_POLICIES = Object.freeze({
  planner: freezeRole({
    id: "planner",
    responsibility: "Goal decomposition, task DAG creation, dependency and priority scheduling",
    memoryScope: "global_task_context",
    maxRiskLevel: "L0",
    allowedTools: [
      "search_memory", "memory_graph_search", "system_graph_search",
      "list_workspace_files", "mission_status", "get_owner_profile"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "linux_system_action", "linux_uia_action", "linux_type_text",
      "linux_key_combo", "linux_mouse", "linux_manage_window", "linux_packages", "linux_processes",
      "linux_user_files", "save_memory", "save_owner_profile", "browser_open", "browser_eval"
    ],
    executionBudget: { maxSteps: 6, maxToolCalls: 8, maxRetries: 1, maxTokens: 4096 },
    defaultTimeoutSeconds: 180
  }),
  web: freezeRole({
    id: "web",
    responsibility: "Browser navigation, website interaction, research, form filling and web workflows",
    memoryScope: "web_history_and_page_evidence",
    maxRiskLevel: "L1",
    allowedTools: [
      "browser_open", "browser_navigate", "browser_snapshot", "browser_click",
      "browser_type", "browser_wait_for", "browser_scroll", "browser_select",
      "browser_screenshot", "browser_eval", "browser_close",
      "web_research", "web_workflow", "web_download_to_file",
      "run_app_workflow", "list_app_adapters", "open_url",
      "search_memory", "save_memory", "memory_graph_search", "get_owner_profile",
      "list_skills", "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "linux_packages", "linux_processes", "linux_system_action",
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_user_files", "save_owner_profile"
    ],
    executionBudget: { maxSteps: 12, maxToolCalls: 20, maxRetries: 2, maxTokens: 6144 },
    defaultTimeoutSeconds: 300
  }),
  computer: freezeRole({
    id: "computer",
    responsibility: "Desktop window, AT-SPI2 accessibility, keyboard, pointer and app interaction",
    memoryScope: "desktop_ui_workflow_memory",
    maxRiskLevel: "L2",
    allowedTools: [
      "linux_metrics", "linux_power_status", "linux_windows", "linux_serial_ports", "linux_focus",
      "linux_dbus_native", "linux_screen_ocr", "linux_mpris", "linux_audio_apps", "linux_compositor", "linux_inotify",
      "linux_manage_window", "linux_uia_tree", "linux_uia_read_text", "linux_uia_action",
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_release_inputs", "linux_screen_capture",
      "linux_perceive", "linux_desktop_events", "linux_wayland_portal", "linux_hardware_drivers", "linux_audio_devices", "linux_mic_capture",
      "linux_camera_devices", "linux_camera_capture", "linux_system_inspect", "linux_system_action",
      "linux_file_search", "linux_user_files", "linux_installed_apps", "linux_processes",
      "linux_process_monitor", "linux_packages", "linux_cli_hub", "privileged_service_query",
      "desktop_companion_status", "desktop_companion_refresh", "desktop_app_control",
      "list_app_adapters", "run_app_workflow", "launch_app",
      "list_skill_macros", "run_skill_macro", "run_shell_command", "terminal_session", "search_memory", "save_memory",
      "list_skills", "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "save_owner_profile", "browser_open", "browser_navigate",
      "browser_snapshot", "browser_click", "browser_type", "browser_screenshot", "browser_eval",
      "browser_close", "open_url", "compile_skill_macro", "propose_skill"
    ],
    executionBudget: { maxSteps: 18, maxToolCalls: 30, maxRetries: 2, maxTokens: 6144 },
    defaultTimeoutSeconds: 300
  }),
  coding: freezeRole({
    id: "coding",
    responsibility: "Code authoring, debugging, file engineering, test execution and staged patch proposals",
    memoryScope: "workspace_project_knowledge",
    maxRiskLevel: "L2",
    allowedTools: [
      "list_workspace_files", "read_workspace_file", "propose_file_change", "patch_workspace_file",
      "git_intelligence", "run_build_test_loop", "analyze_code_and_deps", "propose_skill",
      "linux_user_files", "linux_file_search",
      "engineering_status", "engineering_inspect", "engineering_propose_changes", "self_improvement_propose",
      "list_skill_macros", "run_skill_macro", "run_shell_command", "terminal_session", "search_memory", "save_memory",
      "memory_graph_search", "system_graph_search", "antigravity_doctor", "get_pc_status",
      "list_skills", "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_uia_action", "linux_system_action",
      "linux_packages", "linux_processes", "privileged_service_restart", "browser_open", "browser_eval", "save_owner_profile"
    ],
    executionBudget: { maxSteps: 18, maxToolCalls: 30, maxRetries: 2, maxTokens: 8192 },
    defaultTimeoutSeconds: 420
  }),
  system: freezeRole({
    id: "system",
    responsibility: "Ubuntu diagnostics, processes, services, hardware telemetry and allowlisted system actions",
    memoryScope: "host_configuration_diagnostics",
    maxRiskLevel: "L2",
    allowedTools: [
      "get_pc_status", "linux_metrics", "linux_power_status",
      "linux_system_inspect", "linux_system_action",
      "linux_processes", "linux_process_monitor", "linux_hardware_drivers",
      "linux_audio_devices", "linux_camera_devices", "linux_serial_ports",
      "linux_installed_apps", "linux_packages", "linux_cli_hub", "linux_user_files",
      "linux_mpris", "linux_audio_apps", "linux_inotify", "linux_dbus_native",
      "desktop_companion_status", "desktop_companion_refresh", "linux_desktop_events", "linux_wayland_portal",
      "privileged_broker_status", "privileged_service_query", "privileged_service_logs", "privileged_service_restart", "privileged_service_control", "linux_system_recover",
      "run_shell_command", "terminal_session", "system_graph_status", "system_graph_search",
      "search_memory", "save_memory", "list_skills", "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_uia_action",
      "browser_open", "browser_eval", "save_owner_profile"
    ],
    executionBudget: { maxSteps: 14, maxToolCalls: 24, maxRetries: 2, maxTokens: 6144 },
    defaultTimeoutSeconds: 240
  }),
  research: freezeRole({
    id: "research",
    responsibility: "Autonomous web & workspace fact discovery, source evaluation, architecture synthesis and gap reporting",
    memoryScope: "approved_knowledge_base",
    maxRiskLevel: "L1",
    allowedTools: [
      "search_memory", "save_memory", "memory_graph_search", "system_graph_search",
      "list_workspace_files", "read_workspace_file", "linux_file_search", "get_owner_profile",
      "browser_open", "browser_navigate", "browser_snapshot", "browser_wait_for", "browser_scroll", "browser_screenshot", "browser_close",
      "web_research", "web_download_to_file",
      "run_app_workflow", "list_skills", "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "linux_system_action", "linux_packages", "linux_processes",
      "linux_type_text", "linux_key_combo", "linux_mouse", "browser_eval", "save_owner_profile"
    ],
    executionBudget: { maxSteps: 12, maxToolCalls: 20, maxRetries: 2, maxTokens: 6144 },
    defaultTimeoutSeconds: 240
  }),
  daily: freezeRole({
    id: "daily",
    responsibility: "Personal autonomous routines, personal file organization, reminders, owner preferences and conversational intelligence",
    memoryScope: "approved_personal_memory",
    maxRiskLevel: "L2",
    allowedTools: [
      "search_memory", "save_memory", "memory_graph_search",
      "get_owner_profile", "save_owner_profile",
      "linux_user_files", "linux_file_search", "mission_status",
      "list_app_adapters", "run_app_workflow", "launch_app",
      "linux_installed_apps", "linux_power_status", "linux_metrics",
      "list_skill_macros", "run_skill_macro", "run_goal_workflow",
      "schedule_personal_routine", "list_scheduled_routines", "delete_scheduled_routine",
      "list_skills", "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "linux_packages", "linux_processes",
      "browser_open", "browser_navigate", "browser_snapshot", "browser_close", "browser_eval", "open_url"
    ],
    executionBudget: { maxSteps: 12, maxToolCalls: 20, maxRetries: 2, maxTokens: 6144 },
    defaultTimeoutSeconds: 240
  }),
  vision: freezeRole({
    id: "vision",
    responsibility: "Screenshot analysis, UI grounding and visual verification",
    memoryScope: "visual_context",
    maxRiskLevel: "L0",
    allowedTools: [
      "linux_screen_capture",
      "linux_uia_tree", "linux_uia_read_text", "linux_windows", "linux_metrics", "linux_desktop_events"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "self_improvement_propose",
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_uia_action", "linux_manage_window",
      "linux_system_action", "linux_packages", "linux_processes", "privileged_service_restart",
      "save_memory", "save_owner_profile", "browser_open", "browser_eval"
    ],
    executionBudget: { maxSteps: 6, maxToolCalls: 10, maxRetries: 1, maxTokens: 4096 },
    defaultTimeoutSeconds: 180
  }),
  memory: freezeRole({
    id: "memory",
    responsibility: "Memory retention, TEMPR retrieval, owner profile sync, consolidation, contradiction resolution and feedback",
    memoryScope: "unified_memory_gateway",
    maxRiskLevel: "L1",
    allowedTools: [
      "search_memory", "save_memory", "memory_link_entity", "memory_graph_search",
      "get_owner_profile", "save_owner_profile"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "self_improvement_propose",
      "linux_system_action", "linux_uia_action", "linux_type_text", "linux_key_combo", "linux_mouse",
      "linux_packages", "linux_processes", "privileged_service_restart", "browser_open", "browser_eval"
    ],
    executionBudget: { maxSteps: 8, maxToolCalls: 12, maxRetries: 1, maxTokens: 4096 },
    defaultTimeoutSeconds: 120
  }),
  verifier: freezeRole({
    id: "verifier",
    responsibility: "Independent precondition/postcondition, hash, UI state and test evidence verification",
    memoryScope: "execution_evidence_only",
    maxRiskLevel: "L0",
    allowedTools: [
      "list_workspace_files", "read_workspace_file", "search_memory", "memory_graph_search",
      "system_graph_status", "mission_status", "linux_windows", "linux_metrics",
      "linux_uia_read_text", "linux_system_inspect", "linux_desktop_events", "privileged_broker_status",
      "adaptive_recovery_stats", "antigravity_doctor"
    ],
    forbiddenTools: [
      "propose_file_change", "engineering_propose_changes", "self_improvement_propose", "run_shell_command",
      "save_memory", "save_owner_profile", "linux_uia_action", "linux_type_text", "linux_key_combo",
      "linux_mouse", "linux_manage_window", "linux_system_action", "linux_packages", "linux_processes",
      "privileged_service_restart", "browser_open", "browser_eval"
    ],
    executionBudget: { maxSteps: 8, maxToolCalls: 15, maxRetries: 1, maxTokens: 4096 },
    defaultTimeoutSeconds: 180
  }),
  recovery: freezeRole({
    id: "recovery",
    responsibility: "Failure root-cause diagnosis, safe state inspection, and selection of materially different recovery strategies",
    memoryScope: "recovery_and_failure_evidence",
    maxRiskLevel: "L1",
    allowedTools: [
      "adaptive_recovery_stats", "search_memory", "save_memory", "memory_graph_search",
      "system_graph_status", "system_graph_search", "mission_status", "linux_windows",
      "linux_metrics", "linux_uia_read_text", "linux_system_inspect", "linux_release_inputs",
      "escalate_capability_gap", "antigravity_doctor"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "linux_packages", "linux_processes", "linux_system_action",
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_uia_action", "browser_eval", "save_owner_profile"
    ],
    executionBudget: { maxSteps: 6, maxToolCalls: 10, maxRetries: 2, maxTokens: 4096 },
    defaultTimeoutSeconds: 180
  }),
  orchestrator: freezeRole({
    id: "orchestrator",
    responsibility: "Unified mission coordination, specialist handoff routing, closed-loop execution supervision, and evidence-backed synthesis",
    memoryScope: "global_orchestration_context",
    maxRiskLevel: "L2",
    allowedTools: [
      "mission_status", "search_memory", "save_memory", "memory_graph_search", "system_graph_status", "system_graph_search",
      "list_workspace_files", "read_workspace_file", "get_owner_profile", "get_pc_status", "local_llm_status",
      "list_skills", "list_skill_macros", "list_scheduled_routines", "list_app_adapters", "desktop_companion_status",
      "privileged_broker_status", "adaptive_recovery_stats", "antigravity_doctor",
      "run_goal_workflow", "schedule_personal_routine", "escalate_capability_gap",
      "send_agent_message", "delegate_agent_task", "request_memory_handoff"
    ],
    forbiddenTools: [
      "run_shell_command", "propose_file_change", "engineering_propose_changes", "self_improvement_propose",
      "privileged_service_restart", "linux_packages", "linux_processes", "linux_system_action",
      "linux_type_text", "linux_key_combo", "linux_mouse", "linux_uia_action", "browser_eval", "save_owner_profile"
    ],
    executionBudget: { maxSteps: 14, maxToolCalls: 24, maxRetries: 2, maxTokens: 6144 },
    defaultTimeoutSeconds: 300
  })
});

export function canonicalizeToolName(toolName) {
  const raw = String(toolName || "").trim();
  return CANONICAL_TOOL_ALIASES[raw] || raw;
}

export function normalizeRiskLevel(level) {
  const raw = String(level || "L0").trim().toUpperCase();
  if (raw === "LOW") return "L0";
  if (raw === "MEDIUM") return "L1";
  if (raw === "HIGH") return "L2";
  if (raw === "CRITICAL") return "L3";
  if (Object.hasOwn(RISK_LEVEL_RANK, raw)) return raw;
  throw new Error(`Unsupported V2 risk level: ${level}`);
}

function extractBacktickTokens(text) {
  const tokens = [];
  const regex = /`([a-z0-9_]+)`/gi;
  let match;
  while ((match = regex.exec(String(text || ""))) !== null) {
    tokens.push(match[1]);
  }
  return [...new Set(tokens)];
}

function parseExecutionBudget(text, fallback) {
  const out = { ...fallback };
  for (const key of ["maxSteps", "maxToolCalls", "maxRetries", "maxTokens"]) {
    const m = String(text || "").match(new RegExp(`\\b${key}\\b\\D*(\\d+)`, "i"));
    if (m) out[key] = Number(m[1]);
  }
  return out;
}

function parseTimeoutSeconds(text, fallback) {
  const m = String(text || "").match(/(\d+)\s*seconds?/i) || String(text || "").match(/(\d+)/);
  return m ? Number(m[1]) : fallback;
}

function parseMemoryScope(text) {
  const tokens = extractBacktickTokens(text);
  if (tokens.length > 0) return tokens[0];
  const firstWord = String(text || "").trim().split(/[\s(]+/)[0];
  return firstWord || "";
}

function parseRiskLevelFromSection(text, fallback) {
  const m = String(text || "").match(/\b(L[0-3]|LOW|MEDIUM|HIGH|CRITICAL)\b/i);
  return normalizeRiskLevel(m ? m[1] : fallback);
}

/**
 * Parse an AGENT.md file and validate that all 15 required sections exist.
 */
export function parseAgentMarkdown(markdown, expectedRole = null) {
  const lines = String(markdown || "").split(/\r?\n/);
  const sections = {};
  let current = null;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = heading[1].trim().toLowerCase();
      if (!Object.hasOwn(sections, current)) sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
  }

  const normalizedSections = {};
  for (const key of REQUIRED_AGENT_SECTIONS) {
    const body = (sections[key] || []).join("\n").trim();
    if (!body) {
      throw new Error(`AGENT.md${expectedRole ? ` (${expectedRole})` : ""} is missing required section: '${key}'.`);
    }
    normalizedSections[key] = body;
  }

  const inheritanceMatch = String(markdown || "").match(/^(?:\s*[-*]?\s*(?:inherits?|extends|inherit_from)\s*:\s*(.+))$/im);

  return {
    sections: normalizedSections,
    availableTools: extractBacktickTokens(normalizedSections["available tools"]).map(canonicalizeToolName),
    forbiddenTools: extractBacktickTokens(normalizedSections["forbidden tools"]).map(canonicalizeToolName),
    memoryScope: parseMemoryScope(normalizedSections["memory access scope"]),
    maxRiskLevel: parseRiskLevelFromSection(normalizedSections["max risk level"], "L0"),
    timeoutSeconds: parseTimeoutSeconds(normalizedSections.timeout, 180),
    executionBudget: parseExecutionBudget(normalizedSections["execution budget"], { maxSteps: 6, maxToolCalls: 8, maxRetries: 1, maxTokens: 4096 }),
    declaredInheritance: inheritanceMatch ? inheritanceMatch[1].trim() : null
  };
}

/**
 * Enforce Central Constitution/Policy ceilings over AGENT.md declarations.
 * No agent can inherit or escalate another agent's tools, risk level, or memory scope.
 */
function applyCentralPolicyCeiling(roleId, parsedMd) {
  const policy = CENTRAL_ROLE_POLICIES[roleId];
  if (!policy) {
    throw new Error(`Unknown role '${roleId}' has no Central Policy entry.`);
  }

  const policyAllowSet = new Set(policy.allowedTools);
  const policyForbidSet = new Set(policy.forbiddenTools);
  const overrides = {
    strippedTools: [],
    ignoredInheritance: parsedMd.declaredInheritance,
    riskClampedFrom: null,
    memoryScopeOverriddenFrom: null,
    timeoutClampedFrom: null
  };

  const effectiveTools = [];
  for (const rawTool of parsedMd.availableTools) {
    const tool = canonicalizeToolName(rawTool);
    if (policyAllowSet.has(tool) && !policyForbidSet.has(tool)) {
      if (!effectiveTools.includes(tool)) effectiveTools.push(tool);
    } else {
      overrides.strippedTools.push(tool);
    }
  }

  const effectiveForbidden = [...new Set([
    ...policy.forbiddenTools,
    ...parsedMd.forbiddenTools.filter(t => !policyAllowSet.has(t))
  ])];

  let effectiveRisk = policy.maxRiskLevel;
  if (RISK_LEVEL_RANK[parsedMd.maxRiskLevel] <= RISK_LEVEL_RANK[policy.maxRiskLevel]) {
    effectiveRisk = parsedMd.maxRiskLevel;
  } else {
    overrides.riskClampedFrom = parsedMd.maxRiskLevel;
  }

  if (parsedMd.memoryScope && parsedMd.memoryScope !== policy.memoryScope) {
    overrides.memoryScopeOverriddenFrom = parsedMd.memoryScope;
  }

  const rawTimeout = Number(parsedMd.timeoutSeconds) || policy.defaultTimeoutSeconds;
  const effectiveTimeout = Math.max(5, Math.min(rawTimeout, policy.defaultTimeoutSeconds, 1800));
  if (rawTimeout > policy.defaultTimeoutSeconds) {
    overrides.timeoutClampedFrom = rawTimeout;
  }

  const effectiveBudget = Object.freeze({
    maxSteps: Math.max(1, Math.min(parsedMd.executionBudget.maxSteps, policy.executionBudget.maxSteps)),
    maxToolCalls: Math.max(1, Math.min(parsedMd.executionBudget.maxToolCalls, policy.executionBudget.maxToolCalls)),
    maxRetries: Math.max(0, Math.min(parsedMd.executionBudget.maxRetries, policy.executionBudget.maxRetries)),
    maxTokens: Math.max(256, Math.min(parsedMd.executionBudget.maxTokens, policy.executionBudget.maxTokens))
  });

  return Object.freeze({
    id: policy.id,
    responsibility: policy.responsibility,
    mission: parsedMd.sections.mission,
    memoryScope: policy.memoryScope,
    maxRiskLevel: effectiveRisk,
    allowedTools: Object.freeze(effectiveTools),
    forbiddenTools: Object.freeze(effectiveForbidden),
    executionBudget: effectiveBudget,
    defaultTimeoutSeconds: effectiveTimeout,
    constitutionVersion: AGENT_CONSTITUTION_VERSION,
    sections: Object.freeze({ ...parsedMd.sections }),
    policyOverrides: Object.freeze({
      ...overrides,
      strippedTools: Object.freeze(overrides.strippedTools)
    })
  });
}

let cachedDefaultRegistry = null;

/**
 * Dynamically load Ultrons.Agents/profiles/registry.json and all Ultrons.Agents/profiles/<role>/AGENT.md definitions.
 */
export function loadAgentRegistry({ agentsDir = DEFAULT_AGENTS_DIR, forceReload = false } = {}) {
  const resolvedDir = path.resolve(agentsDir);
  const isDefault = resolvedDir === DEFAULT_AGENTS_DIR;
  if (isDefault && !forceReload && cachedDefaultRegistry) {
    return cachedDefaultRegistry;
  }

  const registryPath = path.join(resolvedDir, "registry.json");
  if (!fsSync.existsSync(registryPath)) {
    throw new Error(`Missing agent registry manifest: ${registryPath}`);
  }
  const manifest = JSON.parse(fsSync.readFileSync(registryPath, "utf8"));

  const discoveredDirs = fsSync.readdirSync(resolvedDir, { withFileTypes: true })
    .filter(ent => ent.isDirectory() && fsSync.existsSync(path.join(resolvedDir, ent.name, "AGENT.md")))
    .map(ent => ent.name);

  const roles = {};
  for (const roleId of Object.keys(CENTRAL_ROLE_POLICIES)) {
    const manifestEntry = Array.isArray(manifest.agents) ? manifest.agents.find(a => a.id === roleId) : null;
    const relMdPath = manifestEntry?.path || path.join(roleId, "AGENT.md");
    const mdPath = path.resolve(resolvedDir, relMdPath);
    if (!mdPath.startsWith(resolvedDir + path.sep) || !fsSync.existsSync(mdPath)) {
      throw new Error(`Missing AGENT.md for canonical role '${roleId}' at ${mdPath}`);
    }
    const mdRaw = fsSync.readFileSync(mdPath, "utf8");
    const parsed = parseAgentMarkdown(mdRaw, roleId);
    roles[roleId] = applyCentralPolicyCeiling(roleId, parsed);
  }

  // Ensure no undeclared/rogue AGENT.md directory grants an unauthorized role
  const unknownDirs = discoveredDirs.filter(d => !Object.hasOwn(CENTRAL_ROLE_POLICIES, d));
  const frozenRegistry = Object.freeze({
    schemaVersion: String(manifest.schemaVersion || "2.0.0"),
    constitutionVersion: AGENT_CONSTITUTION_VERSION,
    agentsDir: resolvedDir,
    legacyAliases: LEGACY_ROLE_ALIASES,
    unknownRoleDirsIgnored: Object.freeze(unknownDirs),
    roles: Object.freeze(roles)
  });

  if (isDefault) cachedDefaultRegistry = frozenRegistry;
  return frozenRegistry;
}

export function resolveAgentRole(agentOrRole) {
  const raw = String(agentOrRole || "").trim().toLowerCase();
  const canonical = Object.hasOwn(CENTRAL_ROLE_POLICIES, raw)
    ? raw
    : (LEGACY_ROLE_ALIASES[raw] || PRIMARY_AGENT_ROLE_MAP[raw.toUpperCase()]);
  if (!canonical || !Object.hasOwn(CENTRAL_ROLE_POLICIES, canonical)) {
    throw new Error(`Unknown V2 specialist agent: ${agentOrRole}`);
  }
  return canonical;
}

export function getAgentDefinition(agentOrRole, options = {}) {
  const canonical = resolveAgentRole(agentOrRole);
  const registry = loadAgentRegistry(options);
  return registry.roles[canonical];
}

export const PRIMARY_FAST_OS_TOOLS = Object.freeze([
  "linux_dbus_native", "linux_system_action", "run_shell_command", "terminal_session",
  "launch_app", "open_url", "linux_mpris", "linux_audio_apps",
  "linux_compositor", "linux_inotify", "get_pc_status", "linux_power_status"
]);

export function getPrimaryAgentPolicy(agentId, options = {}) {
  const upper = String(agentId || "").trim().replace(/^agent:/i, "").toUpperCase();
  const roles = PRIMARY_AGENT_SPECIALIST_ROLES[upper];
  if (!roles) return null;
  const allowed = new Set();
  const forbidden = new Set();
  let maxRisk = "L0";
  let maxBudget = { maxSteps: 8, maxToolCalls: 12, maxRetries: 1, maxTokens: 4096 };
  let maxTimeout = 180;
  for (const r of roles) {
    const def = getAgentDefinition(r, options);
    for (const t of def.allowedTools) allowed.add(t);
    for (const t of def.forbiddenTools) forbidden.add(t);
    if (RISK_LEVEL_RANK[def.maxRiskLevel] > RISK_LEVEL_RANK[maxRisk]) maxRisk = def.maxRiskLevel;
    maxBudget = {
      maxSteps: Math.max(maxBudget.maxSteps, def.executionBudget.maxSteps),
      maxToolCalls: Math.max(maxBudget.maxToolCalls, def.executionBudget.maxToolCalls),
      maxRetries: Math.max(maxBudget.maxRetries, def.executionBudget.maxRetries),
      maxTokens: Math.max(maxBudget.maxTokens, def.executionBudget.maxTokens)
    };
    maxTimeout = Math.max(maxTimeout, def.defaultTimeoutSeconds);
  }
  // Legacy primary-agent execution keeps a compatibility OS-tool floor.
  // Central Brain persona turns opt out so each persona gets only its own policy pack.
  if (options.includeFastOsTools !== false) {
    for (const t of PRIMARY_FAST_OS_TOOLS) allowed.add(t);
  }
  if (options.centralBrainMode === true) {
    for (const t of ["delegate_agent_task", "send_agent_message", "request_memory_handoff"]) {
      allowed.delete(t);
      forbidden.add(t);
    }
  }
  for (const t of allowed) forbidden.delete(t);
  return Object.freeze({
    id: upper,
    canonicalRole: PRIMARY_AGENT_ROLE_MAP[upper],
    specialistRoles: roles,
    memoryScope: PRIMARY_AGENT_MEMORY_SCOPES[upper],
    maxRiskLevel: maxRisk,
    allowedTools: Object.freeze([...allowed]),
    forbiddenTools: Object.freeze([...forbidden]),
    executionBudget: Object.freeze(maxBudget),
    defaultTimeoutSeconds: maxTimeout
  });
}

export function listAgentDefinitions(options = {}) {
  const registry = loadAgentRegistry(options);
  return Object.values(registry.roles);
}

/**
 * Central Policy enforcement for specialist handoffs.
 * Prevents tool escalation, risk escalation, inheritance, and cross-agent memory scope access.
 */
export function authorizeRoleHandoff(handoff = {}, options = {}) {
  if (!handoff || typeof handoff !== "object" || Array.isArray(handoff)) {
    throw new Error("Policy denied: handoff payload must be an object.");
  }
  const spec = getAgentDefinition(handoff.assigned_agent, options);

  if (handoff.inherit_from || handoff.inheritFrom || handoff.inherits || handoff.extends || handoff.escalate_to || handoff.escalateTo) {
    throw new Error(`Policy denied: agent '${spec.id}' cannot inherit or escalate another agent's tools, risk, or memory scope.`);
  }

  const requestedScope = handoff.memory_scope ?? handoff.memoryScope ?? null;
  if (requestedScope !== null && String(requestedScope).trim() !== "" && String(requestedScope).trim() !== spec.memoryScope) {
    throw new Error(`Policy denied: agent '${spec.id}' is locked to memory scope '${spec.memoryScope}', cannot access '${requestedScope}'.`);
  }

  const risk = normalizeRiskLevel(handoff.risk_level);
  if (RISK_LEVEL_RANK[risk] > RISK_LEVEL_RANK[spec.maxRiskLevel]) {
    throw new Error(`Policy denied: agent '${spec.id}' is capped at ${spec.maxRiskLevel}, cannot execute ${risk} handoff.`);
  }

  const allowSet = new Set(spec.allowedTools);
  const forbidSet = new Set(spec.forbiddenTools);
  const requestedTools = Array.isArray(handoff.allowed_tools) ? handoff.allowed_tools : [];
  const canonicalTools = requestedTools.map(rawTool => {
    const toolName = canonicalizeToolName(rawTool);
    if (forbidSet.has(toolName) || !allowSet.has(toolName)) {
      throw new Error("Policy denied: agent '" + spec.id + "' is not authorized to use tool '" + toolName + "'.");
    }
    return toolName;
  });

  return {
    authorized: true,
    agent: spec.id,
    memoryScope: spec.memoryScope,
    riskLevel: risk,
    allowedTools: canonicalTools,
    executionBudget: spec.executionBudget,
    constitutionVersion: spec.constitutionVersion
  };
}
