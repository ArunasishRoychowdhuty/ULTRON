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
  tool("linux_app", "Open an installed Linux app, list installed apps/adapters, run an app workflow, open an HTTP/HTTPS URL, manage Ubuntu APT/Snap packages (pkg_search, pkg_show, pkg_install, pkg_upgrade), or run CLI-Anything.", {
    action: { type: "string", enum: ["open", "list", "adapters", "workflow", "url", "pkg_status", "pkg_list", "pkg_search", "pkg_show", "pkg_upgrades", "pkg_install", "pkg_upgrade", "pkg_open_store", "cli_hub"] },
    app: str(160), query: str(120), id: str(120), manager: { type: "string", enum: ["apt", "snap"] }, scope: { type: "string", enum: ["user", "machine", "system"] },
    limit: num(1, 100), url: str(2048), workflow: { type: "object" },
    cliAction: { type: "string", enum: ["status", "local_harnesses", "list", "search", "info", "install"] },
    name: str(64), dryRun: { type: "boolean" }
  }),
  tool("linux_ui", "Inspect live Linux windows, read AT-SPI2 accessibility/OCR/events/Wayland portals, focus/tile/switch workspaces via Compositor, manage a verified window, or capture a screenshot.", {
    action: { type: "string", enum: ["windows", "metrics", "inspect", "read_text", "focus", "manage", "tile", "workspaces", "switch_workspace", "move_workspace", "compositor_status", "screenshot", "ocr", "perceive", "desktop_events", "wayland_portal", "app_control"] },
    hwnd: num(0, Number.MAX_SAFE_INTEGER), title: str(160), app: str(120), target: str(200),
    maxDepth: num(1, 4), maxNodes: num(1, 120), maxChars: num(1, 20000),
    windowAction: { type: "string", enum: ["minimize", "maximize", "restore", "move_resize", "tile", "close_safe"] },
    tileMode: { type: "string", enum: ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "center", "maximize", "restore"] },
    workspaceIndex: num(0, 32),
    x: num(-3840, 7680), y: num(-2160, 4320), width: num(100, 3840), height: num(100, 2160),
    mode: str(40), imagePath: str(500), lang: str(32), durationMs: num(50, 3000), maxEvents: num(1, 100), eventTypes: { type: "array", items: str(60) },
    portal: { type: "string", enum: ["status", "screencast", "remotedesktop"] }, portalAction: { type: "string", enum: ["status", "prepare", "start", "close"] },
    sessionHandle: str(200), keepSession: { type: "boolean" }, dryRun: { type: "boolean" },
    purpose: str(300), fresh: { type: "boolean" }, timeoutMs: num(500, 90000), params: { type: "object" }
  }),
  tool("linux_input", "Perform safety-bounded foreground AT-SPI2 or input, type text, send an allowlisted key combination, click/drag, or release tracked inputs.", {
    action: { type: "string", enum: ["type_text", "key_combo", "mouse", "uia_action", "release"] },
    hwnd: num(1, Number.MAX_SAFE_INTEGER), target: str(200), value: str(2000),
    uiaAction: { type: "string", enum: ["auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"] },
    text: str(4000), combo: str(80), x: num(-3840, 7680), y: num(-2160, 4320),
    mouseAction: { type: "string", enum: ["move", "click", "left_click", "double_click", "right_click", "scroll_up", "scroll_down", "drag", "hold"] },
    endX: num(-3840, 7680), endY: num(-2160, 4320), steps: num(2, 20), durationMs: num(0, 4000),
    purpose: str(300), dryRun: { type: "boolean" }
  }),
  tool("linux_file", "Safely inspect, edit, patch, git-manage, or test files in user folders and workspaces.", {
    action: { type: "string", enum: ["roots", "list", "info", "read", "write", "mkdir", "copy", "move", "rename", "trash", "search", "inotify_status", "inotify_events", "workspace_list", "workspace_read", "workspace_propose", "workspace_patch", "git", "test_loop", "analyze_code", "open_in_editor"] },
    scope: { type: "string", enum: ["desktop", "downloads", "documents", "home", "projects", "tmp", "custom"] }, path: str(500),
    destScope: { type: "string", enum: ["desktop", "downloads", "documents", "home", "projects", "tmp", "custom"] }, destPath: str(500),
    filter: str(120), limit: num(1, 200), overwrite: { type: "boolean" }, dryRun: { type: "boolean" },
    query: str(500), workspace: str(100), file: str(500), content: str(150000), reason: str(1000),
    target: str(4000), replacement: str(4000), edits: { type: "array", items: { type: "object" } },
    gitAction: { type: "string", enum: ["status", "diff", "log", "branches", "create_branch", "checkout", "stage", "commit"] },
    branch: str(120), message: str(500), files: { type: "array", items: str(240) }, diffTarget: str(120)
  }),
  tool("linux_sys", "Read Ubuntu Linux PC/RAM/battery/LLM/OS health, control PipeWire audio & MPRIS media, capture audio/camera, run system recovery, manage processes/services/hardware, or run shell/PTY.", {
    action: { type: "string", enum: ["status", "power", "volume", "audio_apps", "audio_duck", "mpris", "dbus", "processes", "process_monitor", "inspect", "service", "service_logs", "service_restart", "service_control", "system_recover", "hardware", "serial", "audio_devices", "camera_devices", "mic_capture", "camera_capture", "system_action", "shell", "terminal", "local_llm", "companion_status", "companion_refresh", "broker_status"] },
    key: { type: "string", enum: ["get", "set", "mute", "unmute", "toggle_mute", "volume_up", "volume_down", "list", "duck", "unduck"] },
    level: num(0, 150), app: str(120), player: str(120), op: str(40), percent: num(5, 100), offsetSeconds: { type: "number" },
    query: str(120), sortBy: { type: "string", enum: ["memory", "cpu", "name", "pid"] },
    limit: num(1, 100), pid: num(1, 2147483647), name: str(120), purpose: str(300), force: { type: "boolean" },
    intervalMs: num(15000, 120000), category: str(40), service: str(32), filter: str(64), lines: num(1, 100),
    command: str(4000), workspace: str(120), cwd: str(500),
    mode: str(40), actionName: str(80), params: { type: "object" }, dryRun: { type: "boolean" }
  }),
  tool("linux_browser", "Use Obscura/Scrapling/CDP browser to research the web, run workflows, download safe pages, open/navigate/read/wait/scroll/select/click/type/screenshot/eval/close pages, or play YouTube.", {
    action: { type: "string", enum: ["research", "workflow", "download", "open", "navigate", "snapshot", "wait_for", "scroll", "select", "click", "type", "screenshot", "eval", "close", "youtube_play"] },
    url: str(2048), urls: { type: "array", items: str(1024) }, selector: str(500), text: str(1000), expression: str(2000),
    urlIncludes: str(500), value: str(300), label: str(300),
    x: { type: "number" }, y: { type: "number" }, query: str(500), timeoutMs: num(200, 60000),
    maxTextLength: num(10, 100000), maxLinks: num(1, 500), maxFields: num(1, 200),
    maxSources: num(1, 5), stealth: { type: "boolean" }, steps: { type: "array", items: { type: "object" } },
    startUrl: str(2048), filename: str(120), format: { type: "string", enum: ["markdown", "text", "html", "json", "original"] }
  }),
  tool("memory", "Search or save ULTRON memory & entity graph, list/propose skills, or run/compile deterministic macros.", {
    action: { type: "string", enum: ["search", "save", "link", "graph_search", "skills", "propose_skill", "macros", "run_macro", "compile_macro"] },
    query: str(500), tier: { type: "string", enum: ["personal", "episodic", "semantic", "procedural", "failure"] },
    text: str(3000), category: str(40), rootCause: str(1000), verifiedFix: str(1200),
    subject: str(300), predicate: str(80), object: str(300), entity: str(200),
    macroId: str(120), name: str(120), description: str(400), instructions: str(6000), triggers: { type: "array", items: str(180) },
    steps: { type: "array", items: { type: "object" } }, dryRun: { type: "boolean" }
  }),
  tool("ultron", "Coordinate 5 agents, inspect missions/system graph/engineering/owner profile, run goal workflows, schedule routines, recover, or escalate.", {
    action: { type: "string", enum: ["mission", "graph_status", "graph_search", "graph_rebuild", "engineering_status", "engineering_inspect", "engineering_propose", "self_improvement", "recovery", "escalate", "antigravity", "owner_profile_get", "owner_profile_save", "goal_workflow", "routines", "schedule_routine", "delete_routine", "send_message", "delegate", "memory_handoff"] },
    missionId: str(120), query: str(500), limit: num(1, 12), workspace: str(100), objective: str(2000),
    reason: str(1000), topic: str(200), question: str(2500), context: str(4000),
    targetAgent: { type: "string", enum: ["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"] },
    fromAgent: { type: "string", enum: ["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"] },
    message: str(2000), maxRounds: num(1, 8),
    category: str(100), mode: str(40), id: str(120), name: str(120), scheduleKind: str(20), scheduleTime: str(20),
    intervalMinutes: num(1, 1440), runAt: str(64), goal: str(6000), profile: { type: "object" }, dryRun: { type: "boolean" }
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
    metrics: ["linux_metrics", () => ({})],
    inspect: ["linux_uia_tree", a => ({ hwnd: a.hwnd || 0, maxDepth: a.maxDepth || 3, maxNodes: a.maxNodes || 60 })],
    read_text: ["linux_uia_read_text", a => ({ hwnd: a.hwnd || 0, target: a.target || "", maxChars: a.maxChars || 4000 })],
    focus: ["linux_focus", a => ({ hwnd: a.hwnd || 0, title: a.title || a.app || "" })],
    manage: ["linux_manage_window", a => ({ hwnd: a.hwnd, title: a.title || a.app || "", action: a.windowAction, mode: a.tileMode, x: a.x, y: a.y, width: a.width, height: a.height, purpose: a.purpose || "Manage the selected application window" })],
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
    key_combo: ["linux_key_combo", a => ({ targetHwnd: a.hwnd, combo: a.combo, purpose: a.purpose || "Send an allowlisted keyboard shortcut", durationMs: a.durationMs, dryRun: Boolean(a.dryRun) })],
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
    workspace_propose: ["propose_file_change", a => ({ workspace: a.workspace || "sample-project", file: a.file || "", content: a.content || "", reason: a.reason || "Proposed by ULTRON for owner review" })],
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
    engineering_status: ["engineering_status", () => ({})],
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
