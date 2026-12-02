const tool = (name, description, properties, required = ["action"]) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false }
  }
});

const str = (maxLength = 180) => ({ type: "string", maxLength });
const num = (minimum = 0, maximum = 1000000) => ({ type: "integer", minimum, maximum });

export const CORE_TOOL_DEFINITIONS = Object.freeze([
  tool("win_app", "Open an installed app, list installed apps/adapters, run an app workflow, open an HTTP/HTTPS URL, or search/inspect/install/upgrade packages via WinGet (winget_search, winget_show, winget_install) or CLI-Anything.", {
    action: { type: "string", enum: ["open", "list", "adapters", "workflow", "url", "winget_status", "winget_list", "winget_search", "winget_show", "winget_upgrades", "winget_install", "winget_upgrade", "winget_open_store", "cli_hub"] },
    app: str(160), query: str(120), id: str(120), scope: { type: "string", enum: ["user", "machine"] },
    limit: num(1, 100), url: str(2048), workflow: { type: "object" },
    cliAction: { type: "string", enum: ["status", "local_harnesses", "list", "search", "info", "install"] },
    name: str(64), dryRun: { type: "boolean" }
  }),
  tool("win_ui", "Inspect live windows, read window/UI Automation state, focus or manage a verified window, run Mirage object detection, or capture a local screenshot.", {
    action: { type: "string", enum: ["windows", "metrics", "inspect", "read_text", "focus", "manage", "screenshot", "mirage", "app_control"] },
    hwnd: num(0, Number.MAX_SAFE_INTEGER), title: str(160), target: str(200),
    maxDepth: num(1, 4), maxNodes: num(1, 120), maxChars: num(1, 20000),
    windowAction: { type: "string", enum: ["minimize", "maximize", "restore", "move_resize"] },
    x: num(-3840, 7680), y: num(-2160, 4320), width: num(100, 3840), height: num(100, 2160),
    purpose: str(300), fresh: { type: "boolean" }, timeoutMs: num(5000, 90000), params: { type: "object" }
  }),
  tool("win_input", "Perform safety-bounded foreground UI Automation or input, type text, send an allowlisted key combination, click/drag, or release tracked inputs.", {
    action: { type: "string", enum: ["type_text", "key_combo", "mouse", "uia_action", "release"] },
    hwnd: num(1, Number.MAX_SAFE_INTEGER), target: str(200), value: str(2000),
    uiaAction: { type: "string", enum: ["auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"] },
    text: str(1200), combo: str(80), x: num(-3840, 7680), y: num(-2160, 4320),
    mouseAction: { type: "string", enum: ["move", "click", "left_click", "double_click", "right_click", "scroll_up", "scroll_down", "drag", "hold"] },
    endX: num(-3840, 7680), endY: num(-2160, 4320), steps: num(2, 20), durationMs: num(0, 4000),
    purpose: str(300), dryRun: { type: "boolean" }
  }),
  tool("win_file", "Safely inspect or manage files in Desktop/Downloads/Documents, search indexed files, open allowlisted config files in editor, or read/propose workspace file changes.", {
    action: { type: "string", enum: ["roots", "list", "info", "read", "mkdir", "copy", "move", "rename", "trash", "search", "workspace_list", "workspace_read", "workspace_propose", "open_in_editor"] },
    scope: { type: "string", enum: ["desktop", "downloads", "documents"] }, path: str(500),
    destScope: { type: "string", enum: ["desktop", "downloads", "documents"] }, destPath: str(500),
    filter: str(120), limit: num(1, 200), overwrite: { type: "boolean" }, dryRun: { type: "boolean" },
    query: str(500), workspace: str(100), file: str(500), content: str(150000), reason: str(1000)
  }),
  tool("win_sys", "Read PC, RAM, battery, local LLM and OS health, inspect or control allowlisted system features, enumerate processes/services/hardware, or use the process monitor.", {
    action: { type: "string", enum: ["status", "power", "volume", "processes", "process_monitor", "inspect", "service", "hardware", "serial", "audio_devices", "camera_devices", "system_action", "local_llm", "companion_status", "companion_refresh", "broker_status"] },
    key: { type: "string", enum: ["get", "set", "mute", "unmute", "toggle_mute", "volume_up", "volume_down"] },
    level: num(0, 100), query: str(120), sortBy: { type: "string", enum: ["memory", "cpu", "name", "pid"] },
    limit: num(1, 100), pid: num(1, 2147483647), name: str(120), purpose: str(300), force: { type: "boolean" },
    intervalMs: num(15000, 120000), category: str(40), service: str(32), filter: str(64),
    mode: str(40), actionName: str(80), params: { type: "object" }, dryRun: { type: "boolean" }
  }),
  tool("win_browser", "Use the safe browser adapter to open/navigate/read/click/type/screenshot/close pages, or open a visible YouTube search/video.", {
    action: { type: "string", enum: ["open", "navigate", "snapshot", "click", "type", "screenshot", "eval", "close", "youtube_play"] },
    url: str(2048), selector: str(500), text: str(1000), expression: str(2000),
    x: { type: "number" }, y: { type: "number" }, query: str(300), timeoutMs: num(1000, 60000),
    maxTextLength: num(10, 100000), maxLinks: num(1, 500), maxFields: num(1, 200)
  }),
  tool("memory", "Search or save ULTRON memory, list/propose skills, or execute/compile an approved deterministic macro.", {
    action: { type: "string", enum: ["search", "save", "skills", "propose_skill", "macros", "run_macro", "compile_macro"] },
    query: str(500), tier: { type: "string", enum: ["personal", "episodic", "semantic", "procedural", "failure"] },
    text: str(3000), category: str(40), rootCause: str(1000), verifiedFix: str(1200),
    macroId: str(120), name: str(120), description: str(400), instructions: str(6000), triggers: { type: "array", items: str(180) },
    steps: { type: "array", items: { type: "object" } }, dryRun: { type: "boolean" }
  }),
  tool("ultron", "Inspect missions/system graph/engineering/owner profile, run goal workflows, recover a blocked workflow, sync Hermes, escalate a capability gap, or run a MuJoCo status/render task.", {
    action: { type: "string", enum: ["mission", "graph_status", "graph_search", "graph_rebuild", "engineering_status", "engineering_inspect", "engineering_propose", "self_improvement", "recovery", "sync_hermes", "escalate", "antigravity", "mujoco", "owner_profile_get", "owner_profile_save", "goal_workflow"] },
    missionId: str(120), query: str(500), limit: num(1, 12), workspace: str(100), objective: str(2000),
    reason: str(1000), topic: str(200), question: str(2500), context: str(4000),
    category: str(100), mode: str(40), width: num(64, 1920), height: num(64, 1080),
    camera: str(80), outputPath: str(500), goal: str(6000), profile: { type: "object" }, dryRun: { type: "boolean" }
  })
]);

const mappings = {
  win_app: {
    open: ["launch_app", a => ({ app: a.app, dryRun: Boolean(a.dryRun) })],
    list: ["windows_installed_apps", a => ({ query: a.query || "", limit: a.limit || 50 })],
    adapters: ["list_app_adapters", () => ({})],
    workflow: ["run_app_workflow", a => a.workflow || {}],
    url: ["open_url", a => ({ url: a.url })],
    winget_status: ["windows_winget", () => ({ action: "status" })],
    winget_list: ["windows_winget", a => ({ action: "list", query: a.query || a.app || "", limit: a.limit || 20, dryRun: Boolean(a.dryRun) })],
    winget_search: ["windows_winget", a => ({ action: "search", query: a.query || a.app || "", limit: a.limit || 20, dryRun: Boolean(a.dryRun) })],
    winget_show: ["windows_winget", a => ({ action: "show", id: a.id || "", ...(a.scope ? { scope: a.scope } : {}), dryRun: Boolean(a.dryRun) })],
    winget_upgrades: ["windows_winget", a => ({ action: "upgrades", limit: a.limit || 20, dryRun: Boolean(a.dryRun) })],
    winget_install: ["windows_winget", a => ({ action: "install", id: a.id || "", scope: a.scope || "user", dryRun: Boolean(a.dryRun) })],
    winget_upgrade: ["windows_winget", a => ({ action: "upgrade", id: a.id || "", scope: a.scope || "user", dryRun: Boolean(a.dryRun) })],
    winget_open_store: ["windows_winget", a => ({ action: "open_store", id: a.id || "", query: a.query || a.app || "", dryRun: Boolean(a.dryRun) })],
    cli_hub: ["windows_cli_hub", a => ({ action: a.cliAction || "status", query: a.query || "", name: a.name || a.app || "", limit: a.limit || 25, dryRun: Boolean(a.dryRun) })]
  },
  win_ui: {
    windows: ["windows_list", a => ({ limit: 6 })],
    metrics: ["windows_metrics", () => ({})],
    inspect: ["windows_uia_tree", a => ({ hwnd: a.hwnd || 0, maxDepth: a.maxDepth || 3, maxNodes: a.maxNodes || 60 })],
    read_text: ["windows_uia_read_text", a => ({ hwnd: a.hwnd || 0, target: a.target || "", maxChars: a.maxChars || 4000 })],
    focus: ["windows_focus", a => ({ hwnd: a.hwnd || 0, title: a.title || "" })],
    manage: ["windows_manage_window", a => ({ hwnd: a.hwnd, action: a.windowAction, x: a.x, y: a.y, width: a.width, height: a.height, purpose: a.purpose || "Manage the selected application window" })],
    screenshot: ["windows_screen_capture", a => ({ hwnd: a.hwnd || 0 })],
    mirage: ["mirage_analyze_desktop", a => ({ ...(Number.isInteger(a.hwnd) ? { hwnd: a.hwnd } : {}), ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}) })],
    app_control: ["desktop_app_control", a => a.params || {}]
  },
  win_input: {
    type_text: ["windows_type_text", a => ({ targetHwnd: a.hwnd, text: a.text, purpose: a.purpose || "Type text into the verified foreground application", dryRun: Boolean(a.dryRun) })],
    key_combo: ["windows_key_combo", a => ({ targetHwnd: a.hwnd, combo: a.combo, purpose: a.purpose || "Send an allowlisted keyboard shortcut", durationMs: a.durationMs, dryRun: Boolean(a.dryRun) })],
    mouse: ["windows_mouse", a => ({ targetHwnd: a.hwnd, x: a.x, y: a.y, action: a.mouseAction || "click", endX: a.endX, endY: a.endY, steps: a.steps, durationMs: a.durationMs, purpose: a.purpose || "Use bounded pointer input in the verified foreground window", dryRun: Boolean(a.dryRun) })],
    uia_action: ["windows_uia_action", a => ({ targetHwnd: a.hwnd, target: a.target, action: a.uiaAction || "auto", value: a.value || "", purpose: a.purpose || "Invoke the selected visible UI Automation control", dryRun: Boolean(a.dryRun) })],
    release: ["windows_release_inputs", a => ({ trackedOnly: true })]
  },
  win_file: {
    roots: ["windows_user_files", a => ({ action: "roots" })],
    list: ["windows_user_files", a => ({ action: "list", scope: a.scope || "downloads", path: a.path || "", filter: a.filter || "", limit: a.limit || 100 })],
    info: ["windows_user_files", a => ({ action: "info", scope: a.scope || "downloads", path: a.path || "" })],
    read: ["windows_user_files", a => ({ action: "read_text", scope: a.scope || "downloads", path: a.path || "" })],
    mkdir: ["windows_user_files", a => ({ action: "mkdir", scope: a.scope || "downloads", path: a.path || "" })],
    copy: ["windows_user_files", a => ({ action: "copy", scope: a.scope || "downloads", path: a.path || "", destScope: a.destScope || "documents", destPath: a.destPath || "", overwrite: Boolean(a.overwrite) })],
    move: ["windows_user_files", a => ({ action: "move", scope: a.scope || "downloads", path: a.path || "", destScope: a.destScope || "documents", destPath: a.destPath || "" })],
    rename: ["windows_user_files", a => ({ action: "rename", scope: a.scope || "downloads", path: a.path || "", destPath: a.destPath || "" })],
    trash: ["windows_user_files", a => ({ action: "trash", scope: a.scope || "downloads", path: a.path || "" })],
    search: ["windows_file_search", a => ({ query: a.query || "", limit: a.limit || 25 })],
    workspace_list: ["list_workspace_files", a => ({ workspace: a.workspace || "sample-project" })],
    workspace_read: ["read_workspace_file", a => ({ workspace: a.workspace || "sample-project", file: a.file || "" })],
    workspace_propose: ["propose_file_change", a => ({ workspace: a.workspace || "sample-project", file: a.file || "", content: a.content || "", reason: a.reason || "Proposed by ULTRON for owner review" })],
    open_in_editor: ["open_in_editor", a => ({ file: a.file || a.path || "" })]
  },
  win_sys: {
    status: ["get_pc_status", () => ({})],
    power: ["windows_power_status", () => ({})],
    volume: ["windows_system_action", a => ({ action: "audio_volume", params: { key: a.key || "get", ...(a.level !== undefined ? { level: a.level } : {}), dryRun: Boolean(a.dryRun) } })],
    processes: ["windows_processes", a => ({ action: "list", query: a.query || "", sortBy: a.sortBy || "memory", limit: a.limit || 25 })],
    process_monitor: ["windows_process_monitor", a => ({ action: a.mode || "status", intervalMs: a.intervalMs || 15000 })],
    inspect: ["windows_system_inspect", a => ({ category: a.category || "summary" })],
    service: ["privileged_service_query", a => ({ service: a.service || "Spooler" })],
    hardware: ["windows_hardware_drivers", a => ({ filter: a.filter || "", limit: a.limit || 60 })],
    serial: ["windows_serial_ports", a => ({ limit: a.limit || 64 })],
    audio_devices: ["windows_audio_devices", () => ({})],
    camera_devices: ["windows_camera_devices", () => ({})],
    system_action: ["windows_system_action", a => ({ action: a.actionName || "", params: a.params || {} })],
    local_llm: ["local_llm_status", () => ({})],
    companion_status: ["desktop_companion_status", () => ({})],
    companion_refresh: ["desktop_companion_refresh", () => ({})],
    broker_status: ["privileged_broker_status", () => ({})]
  },
  win_browser: {
    open: ["browser_open", a => ({ url: a.url, timeoutMs: a.timeoutMs })],
    navigate: ["browser_navigate", a => ({ url: a.url, timeoutMs: a.timeoutMs })],
    snapshot: ["browser_snapshot", a => ({ maxTextLength: a.maxTextLength, maxLinks: a.maxLinks, maxFields: a.maxFields })],
    click: ["browser_click", a => ({ selector: a.selector, text: a.text, x: a.x, y: a.y })],
    type: ["browser_type", a => ({ selector: a.selector, text: a.text })],
    screenshot: ["browser_screenshot", () => ({})],
    eval: ["browser_eval", a => ({ expression: a.expression })],
    close: ["browser_close", () => ({})],
    youtube_play: ["run_app_workflow", a => ({ app: "browser", action: "youtube_play", query: a.query || "" })]
  },
  memory: {
    search: ["search_memory", a => ({ query: a.query || "", tier: a.tier })],
    save: ["save_memory", a => ({ text: a.text || "", category: a.category || "project", rootCause: a.rootCause || "", verifiedFix: a.verifiedFix || "" })],
    skills: ["list_skills", () => ({})],
    propose_skill: ["propose_skill", a => ({ name: a.name || "", description: a.description || "", instructions: a.instructions || "", category: a.category || "custom" })],
    macros: ["list_skill_macros", () => ({})],
    run_macro: ["run_skill_macro", a => ({ macro: a.macroId || a.macro || a.query || "", dryRun: Boolean(a.dryRun) })],
    compile_macro: ["compile_skill_macro", a => ({ name: a.name || "", description: a.description || "", triggers: a.triggers || [], steps: a.steps || [] })]
  },
  ultron: {
    mission: ["mission_status", a => ({ missionId: a.missionId || "" })],
    graph_status: ["system_graph_status", () => ({})],
    graph_search: ["system_graph_search", a => ({ query: a.query || "", limit: a.limit || 6 })],
    graph_rebuild: ["system_graph_rebuild", () => ({})],
    engineering_status: ["engineering_status", () => ({})],
    engineering_inspect: ["engineering_inspect", a => ({ workspace: a.workspace || "sample-project", objective: a.objective || "" })],
    engineering_propose: ["engineering_propose_changes", a => ({ workspace: a.workspace || "sample-project", objective: a.objective || "", reason: a.reason || "" })],
    self_improvement: ["self_improvement_propose", a => ({ objective: a.objective || "", reason: a.reason || "" })],
    recovery: ["adaptive_recovery_stats", a => ({ category: a.category || "" })],
    sync_hermes: ["sync_hermes", () => ({})],
    escalate: ["escalate_capability_gap", a => ({ topic: a.topic || "", question: a.question || "", context: a.context || "" })],
    antigravity: ["antigravity_doctor", () => ({})],
    mujoco: ["mujoco_render", a => ({ mode: a.mode || "status", width: a.width || 320, height: a.height || 240, camera: a.camera || "overhead", outputPath: a.outputPath })],
    owner_profile_get: ["get_owner_profile", () => ({})],
    owner_profile_save: ["save_owner_profile", a => a.profile || {}],
    goal_workflow: ["run_goal_workflow", a => ({ goal: a.goal || a.objective || "", dryRun: Boolean(a.dryRun) })]
  }
};

export function resolveCoreToolCall(name, args = {}) {
  const domain = mappings[name];
  if (!domain) throw new Error("Unknown ULTRON core tool: " + name);
  const action = String(args.action || "").trim().toLowerCase();
  const mapping = domain[action];
  if (!mapping) throw new Error("Unsupported " + name + " action: " + (action || "(missing)"));
  const [toolName, mapArgs] = mapping;
  const normalized = mapArgs(args);
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new Error("Core tool argument mapping failed.");
  }
  return { toolName, args: normalized, coreTool: name, action };
}

export const CORE_TOOL_MAPPINGS = mappings;
