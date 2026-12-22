const tool = (name, description, properties, required = ["action"]) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false }
  }
});

const str = () => ({ type: "string" });
const num = () => ({ type: "integer" });

export const TOOL_SEARCH_DEFINITION = Object.freeze({
  type: "function",
  function: {
    name: "tool_search",
    description: "Search ULTRON tools by keyword to load schemas on demand.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or task goal (e.g. 'wifi', 'patch file', 'battery', 'youtube')." },
        category: { type: "string", enum: ["all", "os", "ui", "files", "browser", "memory", "code", "system"] },
        limit: { type: "integer", description: "Max tools to load (1-6, default 4)." }
      },
      required: ["query"],
      additionalProperties: false
    }
  }
});

/**
 * Canonical replacements for overlapping legacy tools so tool_search never
 * surfaces duplicate tools that perform the same operation.
 */
export const REDUNDANT_TOOL_CANONICAL_MAP = Object.freeze({
  linux_focus: "linux_compositor",
  linux_manage_window: "linux_compositor",
  linux_metrics: "get_pc_status",
  privileged_service_restart: "privileged_service_control",
  open_url: "browser_open",
  engineering_status: "engineering_propose_changes",
  engineering_inspect: "engineering_propose_changes",
  linux_perceive: "linux_system_inspect"
});

export const CORE_TOOL_DEFINITIONS = Object.freeze([
  tool("linux_app", "Launch Linux apps/URLs or manage APT/Snap packages.", {
    action: { type: "string", enum: ["open", "list", "adapters", "workflow", "url", "pkg_status", "pkg_list", "pkg_search", "pkg_show", "pkg_upgrades", "pkg_install", "pkg_upgrade", "pkg_open_store", "cli_hub"] },
    app: str(), query: str(), id: str(), manager: { type: "string", enum: ["apt", "snap"] }, scope: { type: "string", enum: ["user", "machine", "system"] },
    limit: num(), url: str(), workflow: { type: "object" },
    cliAction: { type: "string", enum: ["status", "local_harnesses", "list", "search", "info", "install"] },
    name: str(), dryRun: { type: "boolean" }
  }),
  tool("linux_ui", "Inspect windows/AT-SPI2/OCR/Wayland, tile, or screenshot.", {
    action: { type: "string", enum: ["windows", "inspect", "read_text", "tile", "workspaces", "switch_workspace", "move_workspace", "compositor_status", "screenshot", "ocr", "perceive", "desktop_events", "wayland_portal", "app_control"] },
    hwnd: num(), title: str(), app: str(), target: str(),
    maxDepth: num(), maxNodes: num(), maxChars: num(),
    tileMode: { type: "string", enum: ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "center", "maximize", "restore"] },
    workspaceIndex: num(),
    x: num(), y: num(), width: num(), height: num(),
    mode: str(), imagePath: str(), lang: str(), durationMs: num(), maxEvents: num(), eventTypes: { type: "array", items: str() },
    portal: { type: "string", enum: ["status", "screencast", "remotedesktop"] }, portalAction: { type: "string", enum: ["status", "prepare", "start", "close"] },
    sessionHandle: str(), keepSession: { type: "boolean" }, dryRun: { type: "boolean" },
    purpose: str(), fresh: { type: "boolean" }, timeoutMs: num(), params: { type: "object" }
  }),
  tool("linux_input", "Send AT-SPI2 UIA actions, typing, shortcuts, or mouse input.", {
    action: { type: "string", enum: ["type_text", "key_combo", "mouse", "uia_action", "release"] },
    hwnd: num(), target: str(), value: str(),
    uiaAction: { type: "string", enum: ["auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"] },
    text: str(), combo: str(), x: num(), y: num(),
    mouseAction: { type: "string", enum: ["move", "click", "left_click", "double_click", "right_click", "scroll_up", "scroll_down", "drag", "hold"] },
    endX: num(), endY: num(), steps: num(), durationMs: num(),
    purpose: str(), dryRun: { type: "boolean" }
  }),
  tool("linux_file", "List, read, edit, patch, git-manage, or test files.", {
    action: { type: "string", enum: ["roots", "list", "info", "read", "write", "mkdir", "copy", "move", "rename", "trash", "search", "inotify_status", "inotify_events", "workspace_list", "workspace_read", "workspace_propose", "workspace_patch", "git", "test_loop", "analyze_code", "open_in_editor"] },
    scope: { type: "string", enum: ["desktop", "downloads", "documents", "home", "projects", "tmp", "custom"] }, path: str(),
    destScope: { type: "string", enum: ["desktop", "downloads", "documents", "home", "projects", "tmp", "custom"] }, destPath: str(),
    filter: str(), limit: num(), overwrite: { type: "boolean" }, dryRun: { type: "boolean" },
    query: str(), workspace: str(), file: str(), content: str(), reason: str(),
    target: str(), replacement: str(), edits: { type: "array", items: { type: "object" } },
    gitAction: { type: "string", enum: ["status", "diff", "log", "branches", "create_branch", "checkout", "stage", "commit"] },
    branch: str(), message: str(), files: { type: "array", items: str() }, diffTarget: str()
  }),
  tool("linux_sys", "Inspect PC/power/processes/services, audio/MPRIS, or shell/PTY.", {
    action: { type: "string", enum: ["status", "power", "volume", "audio_apps", "audio_duck", "mpris", "dbus", "processes", "process_monitor", "inspect", "service", "service_logs", "service_restart", "service_control", "system_recover", "hardware", "serial", "audio_devices", "camera_devices", "mic_capture", "camera_capture", "system_action", "shell", "terminal", "local_llm", "companion_status", "companion_refresh", "broker_status"] },
    key: { type: "string", enum: ["get", "set", "mute", "unmute", "toggle_mute", "volume_up", "volume_down", "list", "duck", "unduck"] },
    level: num(), app: str(), player: str(), op: str(), percent: num(), offsetSeconds: { type: "number" },
    query: str(), sortBy: { type: "string", enum: ["memory", "cpu", "name", "pid"] },
    limit: num(), pid: num(), name: str(), purpose: str(), force: { type: "boolean" },
    intervalMs: num(), category: str(), service: str(), filter: str(), lines: num(),
    command: str(), workspace: str(), cwd: str(),
    mode: str(), actionName: str(), params: { type: "object" }, dryRun: { type: "boolean" }
  }),
  tool("linux_browser", "Browse/research web via Obscura/CDP or play YouTube.", {
    action: { type: "string", enum: ["research", "workflow", "download", "open", "navigate", "snapshot", "wait_for", "scroll", "select", "click", "type", "screenshot", "eval", "close", "youtube_play"] },
    url: str(), urls: { type: "array", items: str() }, selector: str(), text: str(), expression: str(),
    urlIncludes: str(), value: str(), label: str(),
    x: { type: "number" }, y: { type: "number" }, query: str(), timeoutMs: num(),
    maxTextLength: num(), maxLinks: num(), maxFields: num(),
    maxSources: num(), stealth: { type: "boolean" }, steps: { type: "array", items: { type: "object" } },
    startUrl: str(), filename: str(), format: { type: "string", enum: ["markdown", "text", "html", "json", "original"] }
  }),
  tool("memory", "Search/save ULTRON memory & graph, skills, or macros.", {
    action: { type: "string", enum: ["search", "save", "link", "graph_search", "skills", "propose_skill", "macros", "run_macro", "compile_macro"] },
    query: str(), tier: { type: "string", enum: ["personal", "episodic", "semantic", "procedural", "failure"] },
    text: str(), category: str(), rootCause: str(), verifiedFix: str(),
    subject: str(), predicate: str(), object: str(), entity: str(),
    macroId: str(), name: str(), description: str(), instructions: str(), triggers: { type: "array", items: str() },
    steps: { type: "array", items: { type: "object" } }, dryRun: { type: "boolean" }
  }),
  tool("ultron", "Inspect missions/graph/profile, goal workflows, or routines.", {
    action: { type: "string", enum: ["mission", "graph_status", "graph_search", "graph_rebuild", "engineering_inspect", "engineering_propose", "self_improvement", "recovery", "escalate", "antigravity", "owner_profile_get", "owner_profile_save", "goal_workflow", "routines", "schedule_routine", "delete_routine", "send_message", "delegate", "memory_handoff"] },
    missionId: str(), query: str(), limit: num(), workspace: str(), objective: str(),
    reason: str(), topic: str(), question: str(), context: str(),
    targetAgent: { type: "string", enum: ["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"] },
    fromAgent: { type: "string", enum: ["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"] },
    message: str(), maxRounds: num(),
    category: str(), mode: str(), id: str(), name: str(), scheduleKind: str(), scheduleTime: str(),
    intervalMinutes: num(), runAt: str(), goal: str(), profile: { type: "object" }, dryRun: { type: "boolean" }
  })
]);

const mappings = {
  linux_app: {
    open: ["launch_app", a => ({ app: a.app, dryRun: Boolean(a.dryRun) })],
    list: ["linux_installed_apps", a => ({ query: a.query || "", limit: a.limit || 50 })],
    adapters: ["list_app_adapters", () => ({})],
    workflow: ["run_app_workflow", a => a.workflow || {}],
    url: ["open_url", a => ({ url: a.url })],
    pkg_status: ["linux_packages", a => ({ action: "status", ...(a.manager ? { manager: a.manager } : {}) })],
    pkg_list: ["linux_packages", a => ({ action: "list", ...(a.manager ? { manager: a.manager } : {}), query: a.query || a.app || "", limit: a.limit || 20, dryRun: Boolean(a.dryRun) })],
    pkg_search: ["linux_packages", a => ({ action: "search", ...(a.manager ? { manager: a.manager } : {}), query: a.query || a.app || "", limit: a.limit || 20, dryRun: Boolean(a.dryRun) })],
    pkg_show: ["linux_packages", a => ({ action: "show", ...(a.manager ? { manager: a.manager } : {}), id: a.id || "", ...(a.scope ? { scope: a.scope } : {}), dryRun: Boolean(a.dryRun) })],
    pkg_upgrades: ["linux_packages", a => ({ action: "upgrades", ...(a.manager ? { manager: a.manager } : {}), limit: a.limit || 20, dryRun: Boolean(a.dryRun) })],
    pkg_install: ["linux_packages", a => ({ action: "install", ...(a.manager ? { manager: a.manager } : {}), id: a.id || "", scope: a.scope || "system", dryRun: Boolean(a.dryRun) })],
    pkg_upgrade: ["linux_packages", a => ({ action: "upgrade", ...(a.manager ? { manager: a.manager } : {}), id: a.id || "", scope: a.scope || "system", dryRun: Boolean(a.dryRun) })],
    pkg_open_store: ["linux_packages", a => ({ action: "open_store", id: a.id || "", query: a.query || a.app || "", dryRun: Boolean(a.dryRun) })],
    cli_hub: ["linux_cli_hub", a => ({ action: a.cliAction || "status", query: a.query || "", name: a.name || a.app || "", limit: a.limit || 25, dryRun: Boolean(a.dryRun) })]
  },
  linux_ui: {
    windows: ["linux_windows", a => ({ limit: 6 })],
    inspect: ["linux_uia_tree", a => ({ hwnd: a.hwnd || 0, maxDepth: a.maxDepth || 3, maxNodes: a.maxNodes || 60 })],
    read_text: ["linux_uia_read_text", a => ({ hwnd: a.hwnd || 0, target: a.target || "", maxChars: a.maxChars || 4000 })],
    tile: ["linux_compositor", a => ({ action: "tile", hwnd: a.hwnd || 0, title: a.title || "", app: a.app || "", mode: a.tileMode || "left", purpose: a.purpose || "Tile the selected application window" })],
    workspaces: ["linux_compositor", () => ({ action: "workspaces" })],
    switch_workspace: ["linux_compositor", a => ({ action: "switch_workspace", index: a.workspaceIndex || 0, purpose: a.purpose || "Switch active desktop workspace" })],
    move_workspace: ["linux_compositor", a => ({ action: "move_window_to_workspace", hwnd: a.hwnd || 0, title: a.title || "", app: a.app || "", index: a.workspaceIndex || 0, purpose: a.purpose || "Move window to target workspace" })],
    compositor_status: ["linux_compositor", () => ({ action: "status" })],
    screenshot: ["linux_screen_capture", a => ({ hwnd: a.hwnd || 0 })],
    ocr: ["linux_screen_ocr", a => ({ ...(a.hwnd != null ? { hwnd: a.hwnd } : {}), ...(a.imagePath ? { imagePath: a.imagePath } : {}), ...(a.lang ? { lang: a.lang } : {}) })],
    perceive: ["linux_perceive", a => ({ mode: a.mode || "metrics", ...(a.hwnd != null ? { hwnd: a.hwnd } : {}) })],
    desktop_events: ["linux_desktop_events", a => ({ ...(a.durationMs != null ? { durationMs: a.durationMs } : {}), ...(a.maxEvents != null ? { maxEvents: a.maxEvents } : {}), ...(a.app ? { app: a.app } : {}), ...(Array.isArray(a.eventTypes) ? { eventTypes: a.eventTypes } : {}), dryRun: Boolean(a.dryRun) })],
    wayland_portal: ["linux_wayland_portal", a => ({ action: a.portalAction || "status", ...(a.portal ? { portal: a.portal } : {}), ...(a.sessionHandle ? { sessionHandle: a.sessionHandle } : {}), ...(a.keepSession != null ? { keepSession: Boolean(a.keepSession) } : {}), ...(a.timeoutMs != null ? { timeoutMs: a.timeoutMs } : {}), dryRun: Boolean(a.dryRun) })],
    app_control: ["desktop_app_control", a => a.params || {}]
  },
  linux_input: {
    type_text: ["linux_type_text", a => ({ targetHwnd: a.hwnd, text: a.text, purpose: a.purpose || "Type text into the verified foreground application", dryRun: Boolean(a.dryRun) })],
    key_combo: ["linux_key_combo", a => ({ targetHwnd: a.hwnd, combo: a.combo, purpose: a.purpose || "Send a keyboard shortcut", durationMs: a.durationMs, dryRun: Boolean(a.dryRun) })],
    mouse: ["linux_mouse", a => ({ targetHwnd: a.hwnd, x: a.x, y: a.y, action: a.mouseAction || "click", endX: a.endX, endY: a.endY, steps: a.steps, durationMs: a.durationMs, purpose: a.purpose || "Use bounded pointer input in the verified foreground window", dryRun: Boolean(a.dryRun) })],
    uia_action: ["linux_uia_action", a => ({ targetHwnd: a.hwnd, target: a.target, action: a.uiaAction || "auto", value: a.value || "", purpose: a.purpose || "Invoke the selected visible UI Automation control", dryRun: Boolean(a.dryRun) })],
    release: ["linux_release_inputs", a => ({ trackedOnly: true })]
  },
  linux_file: {
    roots: ["linux_user_files", a => ({ action: "roots" })],
    list: ["linux_user_files", a => ({ action: "list", scope: a.scope || "downloads", path: a.path || "", filter: a.filter || "", limit: a.limit || 100 })],
    info: ["linux_user_files", a => ({ action: "info", scope: a.scope || "downloads", path: a.path || "" })],
    read: ["linux_user_files", a => ({ action: "read_text", scope: a.scope || "downloads", path: a.path || "" })],
    write: ["linux_user_files", a => ({ action: "write_text", scope: a.scope || "home", path: a.path || "", content: a.content || "" })],
    mkdir: ["linux_user_files", a => ({ action: "mkdir", scope: a.scope || "downloads", path: a.path || "" })],
    copy: ["linux_user_files", a => ({ action: "copy", scope: a.scope || "downloads", path: a.path || "", destScope: a.destScope || "documents", destPath: a.destPath || "", overwrite: Boolean(a.overwrite) })],
    move: ["linux_user_files", a => ({ action: "move", scope: a.scope || "downloads", path: a.path || "", destScope: a.destScope || "documents", destPath: a.destPath || "" })],
    rename: ["linux_user_files", a => ({ action: "rename", scope: a.scope || "downloads", path: a.path || "", destPath: a.destPath || "" })],
    trash: ["linux_user_files", a => ({ action: "trash", scope: a.scope || "downloads", path: a.path || "" })],
    search: ["linux_file_search", a => ({ query: a.query || "", scope: a.scope || "profile", limit: a.limit || 25 })],
    inotify_status: ["linux_inotify", () => ({ action: "status" })],
    inotify_events: ["linux_inotify", a => ({ action: "events", scope: a.scope || "", limit: a.limit || 25 })],
    workspace_list: ["list_workspace_files", a => ({ workspace: a.workspace || "sample-project" })],
    workspace_read: ["read_workspace_file", a => ({ workspace: a.workspace || "sample-project", file: a.file || "" })],
    workspace_propose: ["propose_file_change", a => ({ workspace: a.workspace || "sample-project", file: a.file || "", content: a.content || "", reason: a.reason || "Proposed by ULTRON" })],
    workspace_patch: ["patch_workspace_file", a => ({ workspace: a.workspace || "sample-project", file: a.file || "", target: a.target || "", replacement: a.replacement || "", ...(Array.isArray(a.edits) ? { edits: a.edits } : {}), reason: a.reason || "Targeted patch" })],
    git: ["git_intelligence", a => ({ workspace: a.workspace || "sample-project", action: a.gitAction || "status", ...(a.branch ? { branch: a.branch } : {}), ...(a.message ? { message: a.message } : {}), ...(Array.isArray(a.files) ? { files: a.files } : {}), ...(a.diffTarget ? { diffTarget: a.diffTarget } : {}), dryRun: Boolean(a.dryRun) })],
    test_loop: ["run_build_test_loop", a => ({ workspace: a.workspace || "sample-project", ...(a.file ? { file: a.file } : {}) })],
    analyze_code: ["analyze_code_and_deps", a => ({ workspace: a.workspace || "sample-project" })],
    open_in_editor: ["open_in_editor", a => ({ file: a.file || a.path || "" })]
  },
  linux_sys: {
    status: ["get_pc_status", () => ({})],
    power: ["linux_power_status", () => ({})],
    volume: ["linux_system_action", a => ({ action: "audio_volume", params: { key: a.key || "get", ...(a.app ? { app: a.app } : {}), ...(a.level !== undefined ? { level: a.level } : {}), dryRun: Boolean(a.dryRun) } })],
    audio_apps: ["linux_audio_apps", a => ({ action: a.op || a.key || (a.app ? (a.level !== undefined ? "set" : "mute") : "list"), app: a.app || "", level: a.level, dryRun: Boolean(a.dryRun) })],
    audio_duck: ["linux_audio_apps", a => ({ action: a.key === "unduck" || a.op === "unduck" ? "unduck" : "duck", app: a.app || "", percent: a.percent || 20, dryRun: Boolean(a.dryRun) })],
    mpris: ["linux_mpris", a => ({ action: a.op || a.key || "status", player: a.player || a.app || "", offsetSeconds: a.offsetSeconds, level: a.level })],
    dbus: ["linux_dbus_native", a => ({ action: a.op || "network_state", ...(a.percent !== undefined ? { percent: a.percent } : {}), ...(a.params && typeof a.params === "object" ? a.params : {}) })],
    processes: ["linux_processes", a => ({ action: "list", query: a.query || "", sortBy: a.sortBy || "memory", limit: a.limit || 25 })],
    process_monitor: ["linux_process_monitor", a => ({ action: a.mode || "status", intervalMs: a.intervalMs || 15000 })],
    inspect: ["linux_system_inspect", a => ({ category: a.category || "summary" })],
    service: ["privileged_service_query", a => ({ service: a.service || "cups" })],
    service_logs: ["privileged_service_logs", a => ({ service: a.service || "cups", lines: a.lines || 40 })],
    service_restart: ["privileged_service_restart", a => ({ service: a.service || "cups" })],
    service_control: ["privileged_service_control", a => ({ action: a.op || "restart_service", service: a.service || "cups" })],
    system_recover: ["linux_system_recover", a => ({ target: a.mode || "auto", dryRun: Boolean(a.dryRun) })],
    shell: ["run_shell_command", a => ({ command: a.command || a.query || "", ...(a.workspace ? { workspace: a.workspace } : {}), ...(a.cwd ? { cwd: a.cwd } : {}), dryRun: Boolean(a.dryRun) })],
    terminal: ["terminal_session", a => ({ action: a.op || "start", ...(a.command ? { command: a.command } : {}), ...(a.query ? { input: a.query } : {}), ...(a.app ? { sessionId: a.app } : {}), ...(a.workspace ? { workspace: a.workspace } : {}), ...(a.cwd ? { cwd: a.cwd } : {}), dryRun: Boolean(a.dryRun) })],
    hardware: ["linux_hardware_drivers", a => ({ filter: a.filter || "", limit: a.limit || 60 })],
    serial: ["linux_serial_ports", a => ({ limit: a.limit || 64 })],
    audio_devices: ["linux_audio_devices", () => ({})],
    camera_devices: ["linux_camera_devices", () => ({})],
    mic_capture: ["linux_mic_capture", a => ({ dryRun: Boolean(a.dryRun) })],
    camera_capture: ["linux_camera_capture", a => ({ dryRun: Boolean(a.dryRun) })],
    system_action: ["linux_system_action", a => ({ action: a.actionName || "", params: a.params || {} })],
    local_llm: ["local_llm_status", () => ({})],
    companion_status: ["desktop_companion_status", () => ({})],
    companion_refresh: ["desktop_companion_refresh", () => ({})],
    broker_status: ["privileged_broker_status", () => ({})]
  },
  linux_browser: {
    research: ["web_research", a => ({ query: a.query || "", ...(Array.isArray(a.urls) ? { urls: a.urls } : {}), maxSources: a.maxSources || 3, stealth: a.stealth !== false })],
    workflow: ["web_workflow", a => ({ startUrl: a.startUrl || a.url || "", steps: a.steps || [], stealth: a.stealth !== false, timeoutMs: a.timeoutMs })],
    download: ["web_download_to_file", a => ({ url: a.url, filename: a.filename, format: a.format || "markdown" })],
    open: ["browser_open", a => ({ url: a.url, timeoutMs: a.timeoutMs })],
    navigate: ["browser_navigate", a => ({ url: a.url, timeoutMs: a.timeoutMs })],
    snapshot: ["browser_snapshot", a => ({ maxTextLength: a.maxTextLength, maxLinks: a.maxLinks, maxFields: a.maxFields })],
    wait_for: ["browser_wait_for", a => ({ ...(a.selector ? { selector: a.selector } : {}), ...(a.text ? { text: a.text } : {}), ...(a.urlIncludes ? { urlIncludes: a.urlIncludes } : {}), ...(a.timeoutMs != null ? { timeoutMs: a.timeoutMs } : {}) })],
    scroll: ["browser_scroll", a => ({ ...(a.selector ? { selector: a.selector } : {}), ...(a.x != null ? { x: a.x } : {}), ...(a.y != null ? { y: a.y } : {}) })],
    select: ["browser_select", a => ({ selector: a.selector || "", ...(a.value != null ? { value: a.value } : {}), ...(a.label != null ? { label: a.label } : {}) })],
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
    link: ["memory_link_entity", a => ({ subject: a.subject || "", predicate: a.predicate || "related_to", object: a.object || "" })],
    graph_search: ["memory_graph_search", a => ({ entity: a.entity || a.query || "", predicate: a.predicate })],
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
    engineering_inspect: ["engineering_inspect", a => ({ workspace: a.workspace || "sample-project", objective: a.objective || "" })],
    engineering_propose: ["engineering_propose_changes", a => ({ workspace: a.workspace || "sample-project", objective: a.objective || "", reason: a.reason || "" })],
    self_improvement: ["self_improvement_propose", a => ({ objective: a.objective || "", reason: a.reason || "" })],
    recovery: ["adaptive_recovery_stats", a => ({ category: a.category || "" })],
    escalate: ["escalate_capability_gap", a => ({ topic: a.topic || "", question: a.question || "", context: a.context || "" })],
    antigravity: ["antigravity_doctor", () => ({})],
    owner_profile_get: ["get_owner_profile", () => ({})],
    owner_profile_save: ["save_owner_profile", a => a.profile || {}],
    goal_workflow: ["run_goal_workflow", a => ({ goal: a.goal || a.objective || "", dryRun: Boolean(a.dryRun) })],
    routines: ["list_scheduled_routines", () => ({})],
    schedule_routine: ["schedule_personal_routine", a => ({ name: a.name || "", goal: a.goal || a.objective || "", ...(a.scheduleKind ? { scheduleKind: a.scheduleKind } : {}), ...(a.scheduleTime ? { scheduleTime: a.scheduleTime } : {}), ...(a.intervalMinutes ? { intervalMinutes: a.intervalMinutes } : {}), ...(a.runAt ? { runAt: a.runAt } : {}), ...(a.targetAgent ? { targetAgent: a.targetAgent } : {}) })],
    delete_routine: ["delete_scheduled_routine", a => ({ id: a.id || "" })],
    send_message: ["send_agent_message", a => ({ targetAgent: a.targetAgent || "ULTRON", message: a.message || a.objective || "", ...(a.missionId ? { missionId: a.missionId } : {}) })],
    delegate: ["delegate_agent_task", a => ({ targetAgent: a.targetAgent || "ULTRON", objective: a.objective || a.message || "", ...(a.workspace ? { workspace: a.workspace } : {}), ...(a.query ? { memoryContextQuery: a.query } : {}), ...(a.maxRounds ? { maxRounds: a.maxRounds } : {}) })],
    memory_handoff: ["request_memory_handoff", a => ({ fromAgent: a.fromAgent || a.targetAgent || "ULTRON", query: a.query || "", reason: a.reason || "peer_collaboration", ...(a.limit ? { limit: a.limit } : {}) })]
  }
};

const LEGACY_CORE_ACTION_FALLBACKS = {
  linux_ui: {
    metrics: ["get_pc_status", () => ({})],
    focus: ["linux_compositor", a => ({ action: "focus", hwnd: a.hwnd || 0, title: a.title || a.app || "" })],
    manage: ["desktop_app_control", a => ({ targetHwnd: a.hwnd, titleContains: a.title || a.app || "", action: a.windowAction || "tile", tileMode: a.tileMode, x: a.x, y: a.y, width: a.width, height: a.height, purpose: a.purpose || "Manage the selected application window" })]
  },
  ultron: {
    engineering_status: ["engineering_inspect", a => ({ workspace: a.workspace || "sample-project", objective: "Report engineering status" })]
  }
};

export function resolveCoreToolCall(name, args = {}) {
  const domain = mappings[name];
  if (!domain) throw new Error("Unknown ULTRON core tool: " + name);
  const action = String(args.action || "").trim().toLowerCase();
  const mapping = domain[action] || LEGACY_CORE_ACTION_FALLBACKS[name]?.[action];
  if (!mapping) throw new Error("Unsupported " + name + " action: " + (action || "(missing)"));
  const [toolName, mapArgs] = mapping;
  const normalized = mapArgs(args);
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new Error("Core tool argument mapping failed.");
  }
  return { toolName, args: normalized, coreTool: name, action };
}

export const CORE_TOOL_MAPPINGS = mappings;

const CATEGORY_PATTERNS = Object.freeze({
  ui: /^(linux_windows|linux_uia_|linux_compositor|linux_screen_|linux_type_|linux_key_|linux_mouse|linux_release_|linux_focus|linux_manage_|linux_desktop_events|linux_wayland_portal|desktop_app_control|list_app_adapters|run_app_workflow)/,
  files: /^(linux_user_files|linux_file_search|linux_inotify|list_workspace_files|read_workspace_file|propose_file_change|patch_workspace_file|open_in_editor)/,
  code: /^(list_workspace_files|read_workspace_file|propose_file_change|patch_workspace_file|git_intelligence|run_build_test_loop|analyze_code_and_deps|engineering_|self_improvement_propose|run_shell_command|terminal_session)/,
  browser: /^(browser_|web_|open_url|run_app_workflow)/,
  memory: /^(search_memory|save_memory|memory_|list_skills|propose_skill|.*_skill_macro)/,
  os: /^(get_pc_status|linux_power_|linux_dbus_|linux_mpris|linux_audio_|linux_mic_|linux_camera_|linux_hardware_|linux_serial_|linux_processes|linux_process_monitor|linux_packages|linux_installed_apps|linux_cli_hub|linux_system_|launch_app|privileged_|desktop_companion_)/,
  system: /^(mission_status|antigravity_doctor|local_llm_status|escalate_capability_gap|adaptive_recovery_stats|get_owner_profile|save_owner_profile|run_goal_workflow|.*_routine|send_agent_message|delegate_agent_task|request_memory_handoff|system_graph_)/
});

const SEARCH_QUERY_SYNONYMS = [
  [/ওয়াইফাই|ওয়াইফাই|নেটওয়ার্ক|নেটওয়ার্ক|ব্লুটুথ|ব্রাইটনেস|wifi|network|bluetooth|brightness/iu, "dbus network wifi bluetooth brightness"],
  [/ব্যাটারি|পাওয়ার|পাওয়ার|চার্জ|battery|power|charge/iu, "power battery status"],
  [/সাউন্ড|ভলিউম|অডিও|স্পিকার|মিউট|sound|volume|audio|speaker|mute/iu, "audio volume pipewire mpris dbus"],
  [/গান|ভিডিও|মিউজিক|ইউটিউব|প্লে|song|music|video|youtube|play/iu, "mpris youtube play workflow media"],
  [/উইন্ডো|ডেস্কটপ|স্ক্রিনশট|টাইল|ওয়ার্কস্পেস|ওয়ার্কস্পেস|window|desktop|screenshot|tile|workspace/iu, "windows compositor tile screenshot uia"],
  [/ফাইল|ফোল্ডার|ডাউনলোড|ডকুমেন্ট|ফাইলটা|file|folder|downloads|documents/iu, "files file search inotify workspace"],
  [/কোড|প্যাচ|গিট|টেস্ট|টার্মিনাল|শেল|code|patch|git|test|terminal|shell|bash/iu, "patch workspace git test shell terminal"],
  [/ব্রাউজার|ওয়েব|ওয়েব|রিসার্চ|সার্চ|লিংক|সাইট|browser|web|research|search|url|scrape/iu, "browser web research snapshot navigate"],
  [/মেমরি|মেমোরি|মনে|স্কিল|ম্যাক্রো|memory|remember|recall|skill|macro/iu, "memory search save graph skill macro"],
  [/প্রসেস|সার্ভিস|প্যাকেজ|ইনস্টল|ইন্সটল|অ্যাপ|process|service|package|install|apt|snap|app/iu, "processes service packages installed launch app"],
  [/রুটিন|শিডিউল|মিশন|প্রোফাইল|routine|schedule|mission|profile|goal/iu, "routine schedule mission owner profile goal"]
];

const indexCache = new WeakMap();

function inferToolCategories(name) {
  const cats = [];
  for (const [cat, re] of Object.entries(CATEGORY_PATTERNS)) {
    if (re.test(name)) cats.push(cat);
  }
  return cats.length ? cats : ["system"];
}

function buildToolSearchIndex(candidates) {
  const cached = indexCache.get(candidates);
  if (cached) return cached;
  const entries = (Array.isArray(candidates) ? candidates : []).map(def => {
    const fn = def?.function || {};
    const name = String(fn.name || "");
    const desc = String(fn.description || "");
    const propKeys = Object.keys(fn.parameters?.properties || {});
    const categories = inferToolCategories(name);
    const haystack = `${name} ${name.replace(/_/g, " ")} ${desc} ${propKeys.join(" ")} ${categories.join(" ")}`.toLowerCase();
    return { name, desc, categories, haystack, def };
  }).filter(e => e.name);
  indexCache.set(candidates, entries);
  return entries;
}

function expandSearchQuery(query) {
  const raw = String(query || "").normalize("NFKC").toLowerCase();
  const extra = SEARCH_QUERY_SYNONYMS
    .filter(([re]) => re.test(raw))
    .map(([, tokens]) => tokens);
  const full = extra.length ? `${raw} ${extra.join(" ")}` : raw;
  return [...new Set(full.split(/[^a-z0-9_\u0980-\u09ff]+/u).filter(t => t.length >= 2))];
}

/**
 * Search available tools on demand, enforcing allowedSet and collapsing
 * overlapping legacy tools to their single canonical equivalent.
 */
export function searchAvailableTools({ query = "", category = "all", allowedSet = null, candidates = [], limit = 4 } = {}) {
  const entries = buildToolSearchIndex(candidates);
  const cat = String(category || "all").toLowerCase();
  const maxItems = Math.max(1, Math.min(Number(limit) || 4, 8));
  const tokens = expandSearchQuery(query);
  const allowed = allowedSet instanceof Set ? allowedSet : (Array.isArray(allowedSet) ? new Set(allowedSet) : null);

  const byName = new Map();
  for (const e of entries) {
    if (allowed && !allowed.has(e.name)) continue;
    if (cat !== "all" && !e.categories.includes(cat)) continue;
    byName.set(e.name, e);
  }

  const scored = new Map();
  for (const e of byName.values()) {
    let score = 0;
    const nameLow = e.name.toLowerCase();
    for (const tok of tokens) {
      if (nameLow === tok) score += 10;
      else if (nameLow.includes(tok)) score += 5;
      else if (e.haystack.includes(tok)) score += 2;
    }
    if (!tokens.length) score = 1;
    if (score <= 0) continue;

    // Collapse redundant duplicate tools onto their canonical equivalent if both are permitted.
    const canonical = REDUNDANT_TOOL_CANONICAL_MAP[e.name];
    const targetEntry = (canonical && byName.has(canonical)) ? byName.get(canonical) : e;
    const prev = scored.get(targetEntry.name);
    if (!prev || score > prev.score) {
      scored.set(targetEntry.name, { entry: targetEntry, score });
    }
  }

  const ranked = [...scored.values()]
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    .slice(0, maxItems);

  return {
    query: String(query || ""),
    category: cat,
    totalAvailable: byName.size,
    matched: ranked.map(({ entry }) => ({
      name: entry.name,
      categories: entry.categories,
      description: entry.desc.split(".")[0].slice(0, 96)
    })),
    toolDefs: ranked.map(({ entry }) => entry.def)
  };
}

/**
 * Return a compact 1-line capability domain hint for the system prompt.
 */
export function formatToolSearchIndex(allowedSet = null, candidates = []) {
  const entries = buildToolSearchIndex(candidates);
  const allowed = allowedSet instanceof Set ? allowedSet : (Array.isArray(allowedSet) ? new Set(allowedSet) : null);
  const domains = new Set();
  for (const e of entries) {
    if (allowed && !allowed.has(e.name)) continue;
    for (const c of e.categories) domains.add(c);
  }
  if (!domains.size) return "";
  return `Tool discovery: call tool_search(query) to load specialized schemas on demand (domains: ${[...domains].join(", ")}).`;
}
