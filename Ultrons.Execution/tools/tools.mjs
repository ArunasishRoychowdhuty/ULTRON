import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { walkDirectoryEntries } from "../system/directory-walker.mjs";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readJson, updateJson, appendChangeRecords, APP_ROOT, DATA_ROOT, WORKSPACE_ROOT, CHANGE_BACKUPS_ROOT, atomicRename, logEvent, assertNoSymlinkPath, resolveSafeProject as resolveProject, assertSafeProjectPath, assertKillSwitchInactive } from "../../Ultrons.Memory/store/store.mjs";
import { CORE_TOOL_DEFINITIONS, CORE_TOOL_MAPPINGS, resolveCoreToolCall } from "../../Ultrons.Brain/orchestrator/core-tools.mjs";
import { getExecutionModeSync } from "../../Ultrons.Memory/store/mode-policy.mjs";
import { evaluatePolicy, computeArgsHash, resolveCanonicalTool } from "../../Ultrons.Security/policy/index.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { retainMemory, writeMemory, searchMemory, retrieveMemoryContext, retainAgentMemory, retrieveAgentMemory, authorizeMemoryHandoff, upsertMemoryTriple, searchMemoryGraph, getOwnerProfile, updateOwnerProfile, formatOwnerProfileContext } from "../../Ultrons.Memory/store/memory-gateway.mjs";
import { publishAgentMessage } from "../../Ultrons.Brain/runtime/agent-event-bus.mjs";
import { listAgentSkills } from "../../Ultrons.Agents/skill-macros/agent-skills.mjs";
import { resolvePrimaryAgentId } from "../../Ultrons.Brain/orchestrator/agent-registry.mjs";
import { runGoalWorkflow } from "../../Ultrons.Brain/orchestrator/goal-workflow.mjs";
import { getSystemGraphStatus, searchSystemGraph, refreshSystemGraphIfChanged } from "../../Ultrons.Brain/knowledge/system-graph.mjs";
import { getEngineeringStatus, runEngineeringInspect, runEngineeringPropose } from "../engines/code-engine/bridge.mjs";
import { runNativeLinuxPerceive, runLinuxDesktopCommand, checkGitAvailability } from "./native-and-agy.mjs";
import { runNativeAgentCommand } from "../desktop/native-client.mjs";
import { listAppAdapters, runAppAdapterWorkflow, findLightweightEditor } from "../app-adapters/adapters.mjs";
import { runDesktopAppControl } from "../app-adapters/desktop-control.mjs";
import { SYSTEM_CATEGORIES, inspectLinuxSystem, executeLinuxSystemAction, searchLinuxFiles, autonomousSystemRecover } from "../system/linux-manager.mjs";
import { manageUserFiles, discoverInstalledApps, launchInstalledApp, manageLinuxProcesses, manageLinuxPackages, manageCliAnythingHub } from "../system/daily-os-tools.mjs";
import { getMission, listMissions } from "../missions/mission-supervisor.mjs";
import { listAutopilotMissions, saveAutopilotMission, deleteAutopilotMission } from "../system/autopilot-scheduler.mjs";
import {
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_click,
  browser_type,
  browser_wait_for,
  browser_scroll,
  browser_select,
  browser_screenshot,
  browser_eval,
  browser_close
} from "./browser-automation.mjs";
import { searchPublicWebEvidence, webResearch, runWebWorkflow, webDownloadToFile } from "./maya-web-intel.mjs";
import { patchWorkspaceFile, gitIntelligence, runBuildTestLoop, analyzeCodeAndDeps, distillAutonomousSkill } from "./friday-engineering.mjs";
import { localLlmStatus, get12GBRamProfile } from "../../Ultrons.Brain/local-llm/index.mjs";
import { getDesktopCompanionStatus, refreshDesktopCompanion } from "../desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../../Ultrons.Security/privileged/privileged-broker.mjs";
import { getProcessMonitorStatus, takeProcessMonitorSnapshot, startProcessMonitor, stopProcessMonitor } from "../system/process-monitor.mjs";
import { executeTerminalSession } from "../system/terminal-manager.mjs";
import { executePrivilegedOperation } from "../../Ultrons.Security/privileged/privileged-operations.mjs";
import { getAdaptiveRecoveryStats, registerLearnedRecoveryStrategy } from "../../Ultrons.Brain/orchestrator/adaptive-recovery.mjs";
import { compileSkillMacro, listSkillMacros, runCompiledMacro } from "../../Ultrons.Agents/skill-macros/macro-compiler.mjs";
import { proposeSkillVersion, testSkillInSandbox, promoteSkillVersion } from "../../Ultrons.Agents/skill-macros/skill-lifecycle.mjs";
import { executeWithContract } from "./execution-contract.mjs";
import { verifyToolPostcondition } from "./postcondition-verifiers.mjs";

export const toolDefinitions = [
  { type:"function", function:{ name:"system_graph_status", description:"Inspect the persistent ULTRON System Brain Graph, indexing freshness, subsystem counts and architecture artifact paths.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"system_graph_search", description:"Search linked ULTRON subsystem notes and retrieve relevant source files, entry points, capabilities and dependencies for a task. Notes are structural hints; verify live state before acting.", parameters:{type:"object",properties:{query:{type:"string",minLength:2,maxLength:500},limit:{type:"integer",minimum:1,maximum:12}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"system_graph_rebuild", description:"Refresh ULTRON's persistent source architecture graph and linked subsystem notes. Scans only allowlisted source/document files and excludes secrets, runtime state and large binaries.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_companion_status", description:"Inspect whether ULTRON's user-session Desktop Companion is running, which native bridge is available, and when its last safe telemetry heartbeat succeeded.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_companion_refresh", description:"Refresh read-only Desktop Companion telemetry for the current interactive Linux desktop session. This does not capture screenshots or perform input actions.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_broker_status", description:"Check whether ULTRON's Linux PolicyKit/systemd Privileged Broker is available and reporting its allowlisted capabilities. Read-only.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_service_query", description:"Query the live state of an allowlisted Linux systemd service through the Privileged Broker. Read-only; services are restricted to cups, NetworkManager, systemd-resolved, ufw, bluetooth, cron, ssh and power-profiles-daemon.", parameters:{type:"object",properties:{service:{type:"string",enum:["cups","NetworkManager","systemd-resolved","ufw","bluetooth","cron","ssh","power-profiles-daemon"]}},required:["service"],additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_service_logs", description:"Read recent systemd journal logs for an allowlisted Linux service through the Privileged Broker (read-only).", parameters:{type:"object",properties:{service:{type:"string",enum:["cups","NetworkManager","systemd-resolved","ufw","bluetooth","cron","ssh","power-profiles-daemon","ollama","pipewire","wireplumber","dbus","docker","podman"]},lines:{type:"integer",minimum:1,maximum:100}},required:["service"],additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_service_restart", description:"Restart an allowlisted Linux systemd service (cups, NetworkManager, systemd-resolved, bluetooth). Autonomous in Autonomous mode; requires a signed owner approval token in Normal mode.", parameters:{type:"object",properties:{service:{type:"string",enum:["cups","NetworkManager","systemd-resolved","bluetooth"]}},required:["service"],additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_service_control", description:"Start, stop, or restart an allowlisted Linux systemd service through the PolicyKit/systemd Broker (security firewalls/sshd excluded).", parameters:{type:"object",properties:{action:{type:"string",enum:["start_service","stop_service","restart_service"]},service:{type:"string",enum:["cups","NetworkManager","systemd-resolved","bluetooth","power-profiles-daemon","cron","ollama","avahi-daemon"]}},required:["action","service"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_system_recover", description:"Diagnose and execute safe autonomous Ubuntu system recovery (low_memory/ollama model unload, pipewire/audio reset, xdg-desktop-portal reset, desktop_input unlock, network diagnostics).", parameters:{type:"object",properties:{target:{type:"string",enum:["auto","low_memory","ollama","audio","pipewire","desktop_input","portal","network"]},dryRun:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"run_shell_command", description:"Execute Linux shell commands in a selected ULTRON workspace or app root. File deletion, drive-format/raw-write, bootloader/firmware damage and fork-bomb commands are blocked; host reboot/shutdown requires signed owner approval.", parameters:{type:"object",properties:{command:{type:"string",minLength:1,maxLength:4000},workspace:{type:"string"},cwd:{type:"string",maxLength:500},timeoutMs:{type:"integer",minimum:500,maximum:120000},dryRun:{type:"boolean"}},required:["command"],additionalProperties:false} } },
  { type:"function", function:{ name:"search_memory", description:"Search the user's 5-tier ULTRON memory (personal, episodic, semantic, procedural, failure) via FTS5 full-text index.", parameters:{type:"object",properties:{query:{type:"string"},tier:{type:"string",enum:["personal","episodic","semantic","procedural","failure"]}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"save_memory", description:"Save a concise useful fact, pattern, or failure lesson through ULTRON's unified memory gateway with confidence and verification metadata.", parameters:{type:"object",properties:{text:{type:"string"},category:{type:"string",enum:["personal","project","preference","procedure","episodic","semantic","procedural","failure"]},rootCause:{type:"string"},verifiedFix:{type:"string"},confidence:{type:"number",minimum:0,maximum:1},verificationState:{type:"string",enum:["unverified","observed","verified","rejected","superseded"]},sourceRef:{type:"string"}},required:["text","category"],additionalProperties:false} } },
  { type:"function", function:{ name:"memory_link_entity", description:"Create or update a knowledge-graph triple supported by a memory record or source reference. Use stable entity names and a snake_case predicate.", parameters:{type:"object",properties:{subject:{type:"string",minLength:1,maxLength:500},predicate:{type:"string",pattern:"^[a-z][a-z0-9_:.\\-/]{0,63}$"},object:{type:"string",minLength:1,maxLength:500},confidence:{type:"number",minimum:0,maximum:1},verificationState:{type:"string",enum:["unverified","observed","verified","rejected","superseded"]},sourceMemoryId:{type:"string"},sourceRef:{type:"string"}},required:["subject","predicate","object"],additionalProperties:false} } },
  { type:"function", function:{ name:"memory_graph_search", description:"Search ULTRON's memory entity/relation graph. Only observed or verified triples are returned by default.", parameters:{type:"object",properties:{entity:{type:"string"},predicate:{type:"string"},includeUnverified:{type:"boolean"},limit:{type:"integer",minimum:1,maximum:200}},additionalProperties:false} } },
  { type:"function", function:{ name:"propose_skill", description:"Propose a reusable skill based on a successful repeatable workflow. The skill is created disabled and must be enabled by the owner.", parameters:{type:"object",properties:{name:{type:"string"},description:{type:"string"},instructions:{type:"string"},category:{type:"string",enum:["coding","research","system","custom"]}},required:["name","description","instructions","category"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_workspace_files", description:"List files in an approved ULTRON project workspace.", parameters:{type:"object",properties:{workspace:{type:"string"}},required:["workspace"],additionalProperties:false} } },
  { type:"function", function:{ name:"read_workspace_file", description:"Read a text file from an approved project workspace.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"}},required:["workspace","file"],additionalProperties:false} } },
  { type:"function", function:{ name:"propose_file_change", description:"Stage a proposed code/file change for owner review. It does not modify the project until the owner approves it in the ULTRON dashboard.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"},content:{type:"string"},reason:{type:"string"}},required:["workspace","file","content","reason"],additionalProperties:false} } },
  { type:"function", function:{ name:"patch_workspace_file", description:"Apply one or more targeted search/replace hunks inside a project workspace file (staged for approval in Normal mode, applied with backup in Autonomous mode).", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"},target:{type:"string"},replacement:{type:"string"},edits:{type:"array",items:{type:"object",properties:{target:{type:"string"},replacement:{type:"string"}},required:["target","replacement"]}},reason:{type:"string"}},required:["workspace","file"],additionalProperties:false} } },
  { type:"function", function:{ name:"git_intelligence", description:"Run safe workspace Git operations: read-only status/diff/log/branches, or create_branch/checkout/stage/commit (secret files and force flags blocked).", parameters:{type:"object",properties:{workspace:{type:"string"},action:{type:"string",enum:["status","diff","log","branches","create_branch","checkout","stage","commit"]},branch:{type:"string"},message:{type:"string"},files:{type:"array",items:{type:"string"}},diffTarget:{type:"string"},limit:{type:"integer",minimum:1,maximum:50},dryRun:{type:"boolean"}},required:["workspace"],additionalProperties:false} } },
  { type:"function", function:{ name:"run_build_test_loop", description:"Run workspace syntax verification (node --check) and project tests (npm test / pytest), returning structured failure diagnostics for iterative debugging.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"},timeoutMs:{type:"integer",minimum:2000,maximum:60000}},required:["workspace"],additionalProperties:false} } },
  { type:"function", function:{ name:"analyze_code_and_deps", description:"Analyze workspace source files, package dependencies, broken relative imports, and risky security anti-patterns (read-only).", parameters:{type:"object",properties:{workspace:{type:"string"},maxFiles:{type:"integer",minimum:10,maximum:250}},required:["workspace"],additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_status", description:"Check whether the local ULTRON Engineering Engine is installed and report its version.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_inspect", description:"Run ULTRON Engineering Engine read-only inspection on a disposable copy of an approved workspace.", parameters:{type:"object",properties:{workspace:{type:"string"},objective:{type:"string"},maxRuntimeSeconds:{type:"integer"}},required:["workspace","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_propose_changes", description:"Run ULTRON Engineering Engine on a disposable sandbox copy of a workspace and automatically stage all changed files into ULTRON Control Center Pending Approvals queue.", parameters:{type:"object",properties:{workspace:{type:"string"},objective:{type:"string"},reason:{type:"string"},maxRuntimeSeconds:{type:"integer"}},required:["workspace","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"self_improvement_propose", description:"Let ULTRON propose changes to its own source code. ULTRON Engineering Engine edits only a disposable sandbox copy; a separate read-only review pass returns PASS or CHANGES_REQUIRED, allowing one repair and re-review cycle. Syntax and trusted tests run before sanitized diffs are staged into Pending Approvals and opened in a lightweight Linux editor. Original files remain untouched until owner approval. External ChatGPT review is not exposed to model-driven calls and cannot be initiated by the model.", parameters:{type:"object",properties:{objective:{type:"string",minLength:8,maxLength:2000},reason:{type:"string",maxLength:1000}},required:["objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"escalate_capability_gap", description:"Escalate only after local diagnosis and alternate recovery methods fail. ULTRON first tries the configured Cloud reasoning API (browser-free); if unavailable, it performs a lightweight browserless DuckDuckGo search, writes a redacted consultation packet and opens a prefilled ChatGPT handoff by default. External pages are untrusted; never auto-submit forms or send credentials. Any code fix must go through sandbox tests, editor review and owner approval.", parameters:{type:"object",properties:{topic:{type:"string",minLength:4,maxLength:200},question:{type:"string",minLength:8,maxLength:2500},context:{type:"string",maxLength:4000},openInEditor:{type:"boolean"},openChatGptInBrowser:{type:"boolean"},registerStrategy:{type:"boolean"}},required:["topic","question"],additionalProperties:false} } },
  { type:"function", function:{ name:"adaptive_recovery_stats", description:"Read ULTRON's persistent per-method recovery success rates, attempt counts and recent failures.", parameters:{type:"object",properties:{category:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_metrics", description:"Read Linux desktop metrics, display bounds, RAM, and the current active AT-SPI2 window through ULTRON's native Linux engine.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_power_status", description:"Read AC, battery, charging, and power-profiles-daemon status from Linux sysfs through ULTRON's native Linux engine.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_windows", description:"List visible top-level Linux desktop windows via AT-SPI2 with window ID, PID, process path, title and bounds. Use this before any targeted desktop input.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_uia_tree", description:"Inspect a bounded AT-SPI2 accessibility tree for a Linux window. This is read-only; use it to understand controls before proposing an action.", parameters:{type:"object",properties:{hwnd:{type:"integer"},maxDepth:{type:"integer",minimum:1,maximum:4},maxNodes:{type:"integer",minimum:1,maximum:120}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_uia_read_text", description:"Read visible non-password text or control value from a Linux window via AT-SPI2 Text/Value interfaces.", parameters:{type:"object",properties:{hwnd:{type:"integer"},target:{type:"string"},maxChars:{type:"integer",minimum:1,maximum:20000}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_uia_action", description:"Interact semantically with a visible Linux window UI element via AT-SPI2 (accepts label, accessibleId, or #1/#2 index from linux_uia_tree).", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},target:{type:"string"},action:{type:"string",enum:["auto","invoke","toggle","select","expand","collapse","set_text"]},value:{type:"string",maxLength:2000},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","target","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_screen_capture", description:"Capture the current Linux desktop or window when a permitted screenshot backend is available under ULTRON's private data directory.", parameters:{type:"object",properties:{hwnd:{type:"integer"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_screen_ocr", description:"Extract visible text from a Linux window or screenshot via native Tesseract OCR (fallback when AT-SPI2 tree has no text).", parameters:{type:"object",properties:{hwnd:{type:"integer"},imagePath:{type:"string"},lang:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_dbus_native", description:"Direct Ubuntu D-Bus/PipeWire/ACPI/GTK-Actions API (<20ms): volume/media/brightness/power, IdeaPad ACPI (conservation_mode/fan_mode/fn_lock), and app_dbus_* actions.", parameters:{type:"object",properties:{action:{type:"string",enum:["notify","brightness","brightness_get","brightness_set","network_state","network_details","wifi_scan","power_profile","power_profile_get","power_profile_set","volume_get","volume_set","volume_delta","mute","unmute","toggle_mute","play_pause","next","prev","acpi_status","conservation_mode","rapid_charge","fan_mode","fn_lock","app_dbus_list","app_dbus_actions","app_dbus_activate"]},title:{type:"string",maxLength:120},body:{type:"string",maxLength:500},percent:{type:"integer",minimum:0,maximum:100},level:{type:"number",minimum:0,maximum:150},delta:{type:"number",minimum:-100,maximum:100},player:{type:"string",maxLength:120},app:{type:"string",maxLength:120},profile:{type:"string",enum:["balanced","performance","power-saver"]},value:{type:"string",maxLength:120},enabled:{type:"boolean"},mode:{type:"integer",minimum:0,maximum:2},busName:{type:"string",maxLength:120},objectPath:{type:"string",maxLength:160},actionName:{type:"string",maxLength:120},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"terminal_session", description:"Manage persistent interactive PTY shell sessions (start, send_input, read_output, send_ctrl_c, resize, list, kill) for dev servers, builds, Python/REPLs, logs, and SSH.", parameters:{type:"object",properties:{action:{type:"string",enum:["start","send_input","read_output","send_ctrl_c","resize","list","kill"]},sessionId:{type:"string",maxLength:80},command:{type:"string",maxLength:2000},input:{type:"string",maxLength:4000},appendNewline:{type:"boolean"},workspace:{type:"string",maxLength:120},cwd:{type:"string",maxLength:500},cols:{type:"integer",minimum:40,maximum:300},rows:{type:"integer",minimum:12,maximum:120},waitMs:{type:"integer",minimum:0,maximum:2500},maxBytes:{type:"integer",minimum:256,maximum:65536},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_mpris", description:"Direct MPRIS2 D-Bus media control across Chrome/YouTube, Firefox, VLC, Spotify without playerctl or GUI clicks: list players, read track/song info, play/pause/next/prev/stop/seek/volume.", parameters:{type:"object",properties:{action:{type:"string",enum:["players","status","song_info","play","pause","play_pause","next","previous","stop","seek","set_position","volume","open_uri"]},player:{type:"string",maxLength:120},offsetSeconds:{type:"number"},positionSeconds:{type:"number"},level:{type:"number",minimum:0,maximum:100},uri:{type:"string",maxLength:1024}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_audio_apps", description:"Direct PipeWire/Pulse per-app audio control (zero wpctl spawning): list active playback streams, set/adjust/mute a specific app (e.g. chrome, vlc, spotify), or duck/unduck background apps.", parameters:{type:"object",properties:{action:{type:"string",enum:["list","set","mute","unmute","toggle_mute","volume_up","volume_down","duck","unduck"]},app:{type:"string",maxLength:120},level:{type:"number",minimum:0,maximum:150},percent:{type:"integer",minimum:5,maximum:60},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_compositor", description:"Direct <2ms Wayland/Mutter control via org.ultron.Compositor GNOME Shell extension: query exact window geometry, focus, move/resize, split-screen tile, or switch/move workspaces.", parameters:{type:"object",properties:{action:{type:"string",enum:["status","windows","focus","move_resize","tile","workspaces","switch_workspace","move_window_to_workspace"]},hwnd:{type:"integer"},title:{type:"string",maxLength:160},app:{type:"string",maxLength:120},mode:{type:"string",enum:["left","right","top","bottom","top-left","top-right","bottom-left","bottom-right","center","maximize","restore"]},x:{type:"integer"},y:{type:"integer"},width:{type:"integer"},height:{type:"integer"},index:{type:"integer",minimum:0,maximum:32},purpose:{type:"string",maxLength:300},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_inotify", description:"Query ULTRON's zero-polling kernel inotify watcher status, instant file-arrival events (~/Downloads, ~/Desktop, ~/Documents, workspaces), or instant in-memory file index search.", parameters:{type:"object",properties:{action:{type:"string",enum:["status","events","search"]},query:{type:"string",maxLength:120},scope:{type:"string",enum:["profile","desktop","downloads","documents","ultron"]},limit:{type:"integer",minimum:1,maximum:100}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_focus", description:"Focus or query focus readiness of a visible Linux window by ID or title. Blocked by ULTRON's emergency kill-switch.", parameters:{type:"object",properties:{hwnd:{type:"integer"},title:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_manage_window", description:"Minimize, maximize, restore, tile, close_safe, or move/resize a visible user window on Linux.", parameters:{type:"object",properties:{hwnd:{type:"integer"},title:{type:"string",maxLength:160},action:{type:"string",enum:["minimize","maximize","restore","move_resize","tile","close_safe"]},mode:{type:"string",enum:["left","right","top","bottom","top-left","top-right","bottom-left","bottom-right","center","maximize","restore"]},x:{type:"integer"},y:{type:"integer"},width:{type:"integer"},height:{type:"integer"},purpose:{type:"string",minLength:8,maxLength:300}},required:["action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_type_text", description:"Type non-sensitive text into a verified Linux application window (or active desktop in Autonomous mode).", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},text:{type:"string",maxLength:4000},purpose:{type:"string",minLength:8,maxLength:300}},required:["targetHwnd","text","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_key_combo", description:"Send an allowlisted shortcut (when display server permits) to a verified Linux application window.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},combo:{type:"string"},durationMs:{type:"integer",minimum:0,maximum:4000},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","combo","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_mouse", description:"Perform bounded mouse move, click, double_click, right_click, scroll_up, scroll_down, hold, or drag strictly inside a verified Linux window's bounds when supported by the display server.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},x:{type:"integer"},y:{type:"integer"},endX:{type:"integer"},endY:{type:"integer"},steps:{type:"integer",minimum:2,maximum:20},durationMs:{type:"integer",minimum:50,maximum:4000},action:{type:"string",enum:["move","click","left_click","double_click","right_click","scroll_up","scroll_down","drag","hold"]},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","x","y","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_release_inputs", description:"Emergency fail-safe: clear ULTRON tracked input lock/state cleanly on Linux (never blocked by kill-switch).", parameters:{type:"object",properties:{trackedOnly:{type:"boolean"},target:{type:"string",maxLength:32}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_perceive", description:"Read native Linux perception modes through the ULTRON Linux engine (AT-SPI2, PipeWire, V4L2, sysfs, XDG Portal status). Clipboard access is blocked for privacy.", parameters:{type:"object",properties:{mode:{type:"string",enum:["metrics","power","windows","hardware-drivers","audio-devices","camera-devices","uia-tree","uia-read-text","desktop-events","portal-status"]},hwnd:{type:"integer"}},required:["mode"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_desktop_events", description:"Observe bounded AT-SPI2 desktop lifecycle events (window:create, window:destroy, window:activate, object:state-changed, object:children-changed) without background screen or mic capture.", parameters:{type:"object",properties:{durationMs:{type:"integer",minimum:50,maximum:3000},maxEvents:{type:"integer",minimum:1,maximum:100},app:{type:"string",maxLength:120},eventTypes:{type:"array",items:{type:"string"}},dryRun:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_wayland_portal", description:"Inspect Wayland XDG Desktop Portal capabilities or manage user-consented ScreenCast/RemoteDesktop portal sessions (never bypasses compositor consent).", parameters:{type:"object",properties:{portal:{type:"string",enum:["status","screencast","remotedesktop"]},action:{type:"string",enum:["status","prepare","start","close"]},sessionHandle:{type:"string",maxLength:200},keepSession:{type:"boolean"},dryRun:{type:"boolean"},timeoutMs:{type:"integer",minimum:500,maximum:15000}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_hardware_drivers", description:"Query Linux PCI/USB/block/DRM hardware devices and kernel drivers directly via lspci, lsusb, and sysfs.", parameters:{type:"object",properties:{filter:{type:"string",maxLength:64},maxDevices:{type:"integer",minimum:1,maximum:250}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_serial_ports", description:"Read-only inventory of Linux serial ports (/dev/ttyUSB*, /dev/ttyACM*, /dev/serial/by-id). Identifies connected Arduino/ESP32 devices without writing or toggling GPIO.", parameters:{type:"object",properties:{maxPorts:{type:"integer",minimum:1,maximum:128}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_audio_devices", description:"Enumerate Linux PipeWire/ALSA audio hardware endpoints (microphones and speakers) via wpctl/pw-dump.", parameters:{type:"object",properties:{flow:{type:"string",enum:["all","capture","render"]}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_mic_capture", description:"Sample live audio directly from a Linux PipeWire/ALSA microphone (returns RMS, peak, dBFS, sample rate; optional WAV capture).", parameters:{type:"object",properties:{deviceIndex:{type:"integer",minimum:-1,maximum:32},durationMs:{type:"integer",minimum:50,maximum:5000},saveWav:{type:"boolean"},dryRun:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_camera_devices", description:"Enumerate Linux V4L2 hardware camera/webcam devices (/dev/video*).", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_camera_capture", description:"Capture a verified image frame from a Linux V4L2 hardware camera via GStreamer.", parameters:{type:"object",properties:{deviceIndex:{type:"integer",minimum:0,maximum:16},timeoutMs:{type:"integer",minimum:500,maximum:15000},dryRun:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"list_app_adapters", description:"List registered Linux desktop application profiles and universal AT-SPI2 2D GUI control capabilities.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"run_app_workflow", description:"Run Linux workflow: calculator(calculate+expression), browser(discover_browsers, open_url_visible+url, youtube_play+query), settings(list_pages, open_page), editor/files.", parameters:{type:"object",properties:{app:{type:"string",enum:["editor","files","edge","chrome","firefox","browser","settings","calculator","vscode","vlc","gimp"]},action:{type:"string",enum:["calculate","discover_browsers","open_url_visible","youtube_play","open_file_and_verify","inspect_window","list_workspace_dir","create_folder_and_verify","open_folder","research_url","navigate_active","list_pages","open_page"]},expression:{type:"string"},url:{type:"string"},browser:{type:"string"},query:{type:"string"},page:{type:"string"},params:{type:"object",properties:{expression:{type:"string"},url:{type:"string"},browser:{type:"string"},query:{type:"string"},page:{type:"string"}}}},required:["app","action"],additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_app_control", description:"Universal 2D Linux GUI control for any visible application window via org.ultron.Compositor + AT-SPI2 with automatic screenshot fallback on failure/no-delta. First use linux_windows or app matching to identify one unique target. Inspect UI tree/read text/capture, then use semantic UI actions, tiling/workspace, or bounded input.", parameters:{type:"object",properties:{app:{type:"string"},targetHwnd:{type:"integer"},titleContains:{type:"string",maxLength:160},action:{type:"string",enum:["inspect","uia_tree","read_text","capture","focus","minimize","maximize","restore","move_resize","tile","workspace","uia_action","type_text","key_combo","mouse"]},tileMode:{type:"string",enum:["left","right","top","bottom","top-left","top-right","bottom-left","bottom-right","center","maximize","restore"]},workspaceAction:{type:"string",enum:["list","switch","move_window"]},workspaceIndex:{type:"integer",minimum:0,maximum:32},screenshotFallback:{type:"boolean"},element:{type:"string",maxLength:200},uiaAction:{type:"string",enum:["auto","invoke","toggle","select","expand","collapse","set_text"]},value:{type:"string",maxLength:2000},text:{type:"string",maxLength:1200},combo:{type:"string"},mouseAction:{type:"string",enum:["move","click","left_click","double_click","right_click","scroll_up","scroll_down","drag","hold"]},x:{type:"integer"},y:{type:"integer"},endX:{type:"integer"},endY:{type:"integer"},steps:{type:"integer",minimum:2,maximum:20},durationMs:{type:"integer",minimum:50,maximum:4000},purpose:{type:"string",minLength:8,maxLength:300},maxDepth:{type:"integer",minimum:1,maximum:4},maxNodes:{type:"integer",minimum:1,maximum:120},maxChars:{type:"integer",minimum:1,maximum:20000},includeCapture:{type:"boolean"},dryRun:{type:"boolean"},verifyAfter:{type:"boolean"},verifyElement:{type:"string",maxLength:200}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_system_inspect", description:"Inspect typed Linux system inventory (display, audio, network, bluetooth, power, storage, applications, startup, services, user_services, security, updates, devices, peripherals, session_health, os_events, search_index) using native Linux interfaces.", parameters:{type:"object",properties:{category:{type:"string",enum:["summary",...SYSTEM_CATEGORIES]}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_file_search", description:"Search indexed files across Linux XDG user folders (Desktop, Documents, Downloads) and ULTRON workspaces.", parameters:{type:"object",properties:{query:{type:"string",minLength:1,maxLength:120},scope:{type:"string",enum:["profile","desktop","documents","downloads","ultron"]},limit:{type:"integer",minimum:1,maximum:50},dryRun:{type:"boolean"}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_user_files", description:"Manage files inside Desktop, Downloads, Documents (or home, projects, tmp, custom paths in Autonomous mode): roots, list, info, read_text, write_text, mkdir, copy, move, rename, or XDG Trash.", parameters:{type:"object",properties:{action:{type:"string",enum:["roots","list","info","read_text","write_text","mkdir","copy","move","rename","trash"]},scope:{type:"string",enum:["desktop","downloads","documents","home","projects","tmp","custom"]},path:{type:"string",maxLength:500},destScope:{type:"string",enum:["desktop","downloads","documents","home","projects","tmp","custom"]},destPath:{type:"string",maxLength:500},content:{type:"string",maxLength:200000},filter:{type:"string",maxLength:100},overwrite:{type:"boolean"},limit:{type:"integer",minimum:1,maximum:200},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_installed_apps", description:"List or search safe installed Linux desktop applications from .desktop entries.", parameters:{type:"object",properties:{query:{type:"string",maxLength:120},limit:{type:"integer",minimum:1,maximum:100},refresh:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"linux_processes", description:"Monitor running Linux processes (sort by memory/cpu/name/pid) or safely stop non-critical user-session processes.", parameters:{type:"object",properties:{action:{type:"string",enum:["list","stop"]},query:{type:"string",maxLength:120},sortBy:{type:"string",enum:["memory","cpu","name","pid"]},limit:{type:"integer",minimum:1,maximum:100},pid:{type:"integer"},name:{type:"string",maxLength:120},purpose:{type:"string",maxLength:300},force:{type:"boolean"},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_process_monitor", description:"Inspect and control ULTRON's background duplicate-process watcher on Linux. Polls every 15 seconds and logs duplicate instances.", parameters:{type:"object",properties:{action:{type:"string",enum:["status","snapshot","start","stop"]},intervalMs:{type:"integer",minimum:15000,maximum:120000}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_packages", description:"Manage Linux APT/dpkg and Ubuntu Snap packages: check status, search, list, inspect, view upgrades, or install/upgrade packages cleanly (uninstall is blocked).", parameters:{type:"object",properties:{action:{type:"string",enum:["status","list","search","upgrades","show","install","upgrade","open_store"]},manager:{type:"string",enum:["apt","snap"]},query:{type:"string",maxLength:100},id:{type:"string",maxLength:120},scope:{type:"string",enum:["user","machine","system"]},limit:{type:"integer",minimum:1,maximum:50},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_cli_hub", description:"Browse local/registry CLI-Anything software harnesses (GIMP, Blender, Shotcut, Audacity, etc.) and safely install verified local harnesses into ULTRON's Python venv.", parameters:{type:"object",properties:{action:{type:"string",enum:["status","local_harnesses","list","search","info","install"]},query:{type:"string",maxLength:100},name:{type:"string",maxLength:64},limit:{type:"integer",minimum:1,maximum:100},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"linux_system_action", description:"Execute a typed Ubuntu Linux operation (PipeWire volume, power, display, network, settings, voice).", parameters:{type:"object",properties:{action:{type:"string",enum:["audio_volume","set_power_scheme","restore_power_scheme","notify_send","gsettings_get","gsettings_set","user_service","wifi_scan","wifi_connect","wifi_disconnect","bluetooth_scan","bluetooth_connect","bluetooth_disconnect","brightness_get","brightness_set","network_dns_probe","storage_temp_preview","open_settings_page","voice_speak","voice_listen_once"]},params:{type:"object"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"mission_status", description:"Inspect persistent Task DAG missions, checkpoints, and crash-recovery reconciliation status.", parameters:{type:"object",properties:{missionId:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"antigravity_doctor", description:"Inspect the 5-agent ULTRON orchestrator readiness, native engine health, audit chain, and provider status.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"get_pc_status", description:"Read basic Linux host health information such as OS release, RAM, CPU and uptime.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"launch_app", description:"Open an allowlisted Linux preset (editor, calculator, files, firefox, chrome, edge, vscode, gimp) or any safe installed Linux desktop application by name.", parameters:{type:"object",properties:{app:{type:"string",minLength:1,maxLength:160},dryRun:{type:"boolean"}},required:["app"],additionalProperties:false} } },
  { type:"function", function:{ name:"open_in_editor", description:"Open an allowlisted ULTRON configuration, skill, rule, or workspace file in the lightweight Linux editor for owner inspection/editing.", parameters:{type:"object",properties:{file:{type:"string",minLength:1,maxLength:260}},required:["file"],additionalProperties:false} } },
  { type:"function", function:{ name:"open_url", description:"Open a user-requested HTTP or HTTPS webpage in the default browser.", parameters:{type:"object",properties:{url:{type:"string"}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_skills", description:"List enabled ULTRON skills scoped to the calling agent (or filter by agentId).", parameters:{type:"object",properties:{agentId:{type:"string",enum:["ULTRON","JARVIS","FRIDAY","MAYA","PRERONA"]}},additionalProperties:false} } },
  { type:"function", function:{ name:"send_agent_message", description:"Send a structured communication message to another primary agent (ULTRON, JARVIS, FRIDAY, MAYA, PRERONA) over the AgentEventBus.", parameters:{type:"object",properties:{targetAgent:{type:"string",enum:["ULTRON","JARVIS","FRIDAY","MAYA","PRERONA"]},message:{type:"string",minLength:1,maxLength:2000},event:{type:"string",enum:["MESSAGE","TASK_PROGRESS","SYSTEM_ALERT","CONVERSATION_HANDOFF"]},missionId:{type:"string",maxLength:128},artifactRef:{type:"string",maxLength:200}},required:["targetAgent","message"],additionalProperties:false} } },
  { type:"function", function:{ name:"request_memory_handoff", description:"Request an audited explicit MEMORY_HANDOFF to read relevant context from another primary agent's private memory scope.", parameters:{type:"object",properties:{fromAgent:{type:"string",enum:["ULTRON","JARVIS","FRIDAY","MAYA","PRERONA"]},query:{type:"string",minLength:1,maxLength:400},reason:{type:"string",minLength:4,maxLength:240},missionId:{type:"string",maxLength:128},limit:{type:"integer",minimum:1,maximum:10}},required:["fromAgent","query","reason"],additionalProperties:false} } },
  { type:"function", function:{ name:"delegate_agent_task", description:"Delegate a specialized sub-task to another primary agent (JARVIS for Ubuntu/hardware/desktop, FRIDAY for code/files, MAYA for web/research, PRERONA for conversation/personal routines, ULTRON for coordination) under the Single Brain queue.", parameters:{type:"object",properties:{targetAgent:{type:"string",enum:["ULTRON","JARVIS","FRIDAY","MAYA","PRERONA"]},objective:{type:"string",minLength:3,maxLength:4000},workspace:{type:"string",maxLength:120},memoryContextQuery:{type:"string",maxLength:300},maxRounds:{type:"integer",minimum:1,maximum:8}},required:["targetAgent","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_open", description:"Open or attach a CDP browser/Electron session (Obscura/Chrome/Brave/Edge/VS Code via cdpUrl/port/discoverCdp or fresh launch) with strict HTTP/HTTPS URL validation.", parameters:{type:"object",properties:{url:{type:"string"},visible:{type:"boolean"},persistentProfile:{type:"boolean"},profileName:{type:"string",maxLength:48},timeoutMs:{type:"integer",minimum:1000,maximum:60000},discoverCdp:{type:"boolean"},attachRunning:{type:"boolean"},cdpUrl:{type:"string"},port:{type:"integer",minimum:1024,maximum:65535},targetId:{type:"string"},titleIncludes:{type:"string"},urlIncludes:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"get_owner_profile", description:"Read the owner's structured profile (skills, experience, target roles, location, work mode, resume highlights) for job search and personalized workflows.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"save_owner_profile", description:"Create or update the owner's structured profile (name, headline, location, summary, experienceYears, skills, targetRoles, preferredLocations, workMode, languages, education, projects, resumeHighlights).", parameters:{type:"object",properties:{name:{type:"string"},headline:{type:"string"},location:{type:"string"},summary:{type:"string"},experienceYears:{type:"number"},skills:{type:"array",items:{type:"string"}},targetRoles:{type:"array",items:{type:"string"}},preferredLocations:{type:"array",items:{type:"string"}},workMode:{type:"string",enum:["remote","hybrid","onsite","any"]},languages:{type:"array",items:{type:"string"}},education:{type:"string"},projects:{type:"array",items:{type:"string"}},resumeHighlights:{type:"array",items:{type:"string"}},replace:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"run_goal_workflow", description:"Decompose a high-level goal (e.g. find best jobs, build tailored profile, research & compare) into small checkpointed DAG steps, execute them sequentially with visible browser support, and automatically escalate via escalate_capability_gap if blocked.", parameters:{type:"object",properties:{goal:{type:"string",minLength:5,maxLength:6000},workspace:{type:"string",maxLength:120},resumeMissionId:{type:"string",maxLength:128},customSteps:{type:"array",maxItems:8,items:{type:"object",properties:{nodeId:{type:"string",maxLength:80},title:{type:"string",maxLength:140},kind:{type:"string",maxLength:40},role:{type:"string",maxLength:48},personaId:{type:"string",enum:["ULTRON","JARVIS","FRIDAY","MAYA","PRERONA"]},riskTier:{type:"string",enum:["L0","L1","L2","L3"]},approvalRequired:{type:"boolean"},idempotent:{type:"boolean"},dependsOn:{type:"array",items:{type:"string"}},preconditions:{type:"array",items:{type:"string"}},postconditions:{type:"array",items:{type:"string"}},instruction:{type:"string",maxLength:1500}},additionalProperties:false}},visibleBrowser:{type:"boolean"},persistentProfile:{type:"boolean"},escalateOnFailure:{type:"boolean"},dryRun:{type:"boolean"}},required:["goal"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_navigate", description:"Navigate the active headless browser session to an HTTP/HTTPS URL.", parameters:{type:"object",properties:{url:{type:"string"},timeoutMs:{type:"integer",minimum:1000,maximum:60000}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_snapshot", description:"Extract a structured snapshot of text, links, and form fields from the active browser page.", parameters:{type:"object",properties:{maxTextLength:{type:"integer",minimum:10,maximum:100000},maxLinks:{type:"integer",minimum:1,maximum:500},maxFields:{type:"integer",minimum:1,maximum:200}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_click", description:"Click an element in the active browser page by CSS selector, visible text, or coordinates.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},x:{type:"number"},y:{type:"number"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_type", description:"Type text into an input or textarea element matched by CSS selector in the active browser page.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},clear:{type:"boolean"}},required:["selector","text"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_wait_for", description:"Wait for a CSS selector, visible text, or URL substring to appear in the active Obscura/CDP browser page.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},urlIncludes:{type:"string"},timeoutMs:{type:"integer",minimum:200,maximum:30000}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_scroll", description:"Scroll the active Obscura/CDP page by pixel offsets or bring a CSS selector into view.", parameters:{type:"object",properties:{selector:{type:"string"},x:{type:"integer"},y:{type:"integer"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_select", description:"Select an option inside a <select> dropdown in the active browser page by value or visible label.", parameters:{type:"object",properties:{selector:{type:"string"},value:{type:"string"},label:{type:"string"}},required:["selector"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_screenshot", description:"Capture a screenshot (PNG/JPEG/WEBP) of the active browser page.", parameters:{type:"object",properties:{format:{type:"string",enum:["png","jpeg","webp"]},quality:{type:"integer",minimum:1,maximum:100},fullPage:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_eval", description:"Evaluate a JavaScript expression in the active browser page context.", parameters:{type:"object",properties:{expression:{type:"string"}},required:["expression"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_close", description:"Close the active headless browser session and clean up temporary browser state.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"web_research", description:"Run MAYA's stealth Obscura + Scrapling deep web research pipeline over a search query or list of HTTP/HTTPS URLs, returning cited untrusted excerpts and links.", parameters:{type:"object",properties:{query:{type:"string",maxLength:500},urls:{type:"array",items:{type:"string"}},maxSources:{type:"integer",minimum:1,maximum:5},stealth:{type:"boolean"},preferEngine:{type:"string",enum:["auto","obscura","scrapling"]}},additionalProperties:false} } },
  { type:"function", function:{ name:"web_workflow", description:"Execute a bounded multi-step browser workflow on Obscura Stealth CDP (navigate, wait_for, scroll, click, type, select, press_key, snapshot, verify) with automatic transient DOM recovery and sensitive action guards.", parameters:{type:"object",properties:{startUrl:{type:"string"},steps:{type:"array",items:{type:"object"}},visible:{type:"boolean"},stealth:{type:"boolean"},closeAfter:{type:"boolean"},readOnly:{type:"boolean"},timeoutMs:{type:"integer",minimum:1000,maximum:30000}},required:["steps"],additionalProperties:false} } },
  { type:"function", function:{ name:"web_download_to_file", description:"Fetch a web page or safe asset via Obscura/Scrapling and save it cleanly as Markdown, text, HTML, JSON, or safe non-executable file under ULTRON's sandboxed downloads directory.", parameters:{type:"object",properties:{url:{type:"string"},filename:{type:"string",maxLength:120},format:{type:"string",enum:["markdown","text","html","json","original"]},subdir:{type:"string",maxLength:48}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"local_llm_status", description:"Inspect local OpenAI-compatible LLM servers (Ollama, llama.cpp), installed GGUF models, and 8 GB RAM profile.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"list_skill_macros", description:"List compiled deterministic zero-LLM skill macros and their latency stats.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"compile_skill_macro", description:"Compile a verified repeatable sequence of safe desktop/system tools into a zero-LLM deterministic macro.", parameters:{type:"object",properties:{name:{type:"string"},description:{type:"string"},triggers:{type:"array",items:{type:"string"}},steps:{type:"array",items:{type:"object"}}},required:["name","steps"],additionalProperties:false} } },
  { type:"function", function:{ name:"run_skill_macro", description:"Execute a compiled deterministic skill macro with zero LLM inference calls.", parameters:{type:"object",properties:{macro:{type:"string"},dryRun:{type:"boolean"}},required:["macro"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_scheduled_routines", description:"List all persisted personal & autonomous autopilot routines/schedules (daily HH:MM, intervalMinutes, or one-time runAt).", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"schedule_personal_routine", description:"Create or update a persistent recurring personal workflow or daily routine for PRERONA/ULTRON.", parameters:{type:"object",properties:{name:{type:"string"},goal:{type:"string"},scheduleKind:{type:"string",enum:["daily","interval","once"]},scheduleTime:{type:"string"},intervalMinutes:{type:"integer",minimum:1,maximum:1440},runAt:{type:"string"},targetAgent:{type:"string",enum:["PRERONA","ULTRON","JARVIS","FRIDAY","MAYA"]},enabled:{type:"boolean"}},required:["name","goal"],additionalProperties:false} } },
  { type:"function", function:{ name:"delete_scheduled_routine", description:"Delete a persisted personal workflow schedule by id.", parameters:{type:"object",properties:{id:{type:"string"}},required:["id"],additionalProperties:false} } }
];

export { assertSafeProjectPath };

const SELF_EDITABLE_ROOTS = Object.freeze(["Ultrons.Brain", "Ultrons.Memory", "Ultrons.Agents/skill-macros", "Ultrons.Execution", "Ultrons.Interface/control-center", "Ultrons.Tests"]);
const SELF_EDITABLE_EXTENSIONS = new Set([".md", ".txt", ".json", ".js", ".mjs", ".ts", ".tsx", ".css", ".html", ".py", ".yaml", ".yml", ".sh", ".sql"]);

export async function assertSafeSelfEditPath(file) {
  const rel = String(file || "").replace(/\\/g, "/").trim();
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Self-edit path must be a clean relative source path.");
  }
  if (!SELF_EDITABLE_ROOTS.some(root => rel === root || rel.startsWith(root + "/"))) {
    throw new Error("Self-edit is restricted to Ultrons.Brain/, Ultrons.Memory/, Ultrons.Agents/skill-macros/, Ultrons.Execution/, Ultrons.Interface/control-center/ and Ultrons.Tests/.");
  }
  if (!SELF_EDITABLE_EXTENSIONS.has(path.extname(rel).toLowerCase())) {
    throw new Error("This self-source file type is not enabled for staged edits.");
  }
  if (/(^|\/)(?:\.env[^/]*|secrets?|credentials?)(?:\/|$)/i.test(rel)) {
    throw new Error("Self-edit cannot access secrets or credentials.");
  }
  const target = path.resolve(APP_ROOT, rel);
  await assertNoSymlinkPath(APP_ROOT, target);
  return { root: APP_ROOT, target };
}
const EDITOR_ALLOWED_ROOTS = Object.freeze(["Ultrons.Brain", "Ultrons.Memory", "Ultrons.Architecture", "Ultrons.Agents", "Ultrons.Execution", "Ultrons.Interface", "Ultrons.Runtime/scripts", "Ultrons.Runtime/workspaces/projects", "Ultrons.Tests"]);
const EDITOR_ALLOWED_TOP_FILES = new Set(["Ultrons.Memory/AGENT_MEMORY.md", "Ultrons.Memory/MEMORY.md", "Ultrons.Architecture/ARCHITECTURE.md", "README.md", "requirements.txt", "package.json"]);

export async function resolveSafeEditorFile(relFile) {
  const rel = String(relFile || "").replace(/\\/g, "/").trim();
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.split("/").some(p => !p || p === "." || p === "..")) {
    throw new Error("Editor file path must be a clean relative path under ULTRON.");
  }
  if (/(^|\/)(?:\.env[^/]*|secrets?|credentials?|providers\.json)(?:\/|$)/i.test(rel)) {
    throw new Error("Editor access to secrets or credentials is blocked.");
  }
  const allowed = EDITOR_ALLOWED_TOP_FILES.has(rel) || EDITOR_ALLOWED_ROOTS.some(r => rel === r || rel.startsWith(r + "/"));
  if (!allowed) {
    throw new Error("File is outside ULTRON allowlisted config, skill, rule, and workspace paths.");
  }
  const target = path.resolve(APP_ROOT, rel);
  await assertNoSymlinkPath(APP_ROOT, target);
  const stat = await fs.stat(target);
  if (!stat.isFile()) throw new Error("Editor target must be an existing file.");
  return { rel, target };
}

function redactConsultationText(text) {
  return String(text || "")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi, "[REDACTED PRIVATE KEY]")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [REDACTED]")
    .replace(/((?:api[_-]?key|access[_-]?token|client[_-]?secret|password|secret)\s*[:=]\s*)["'\x60]?[^\s"'\x60,;]+/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/g, "[REDACTED_TOKEN]")
    .slice(0, 6000);
}

async function postCloudConsultation(provider, topic, question, context) {
  const httpMod = await import("node:http");
  const httpsMod = await import("node:https");
  const cleanBase = String(provider.apiBase || "").replace(/\/+$/, "");
  const urlStr = cleanBase.endsWith("/chat/completions") ? cleanBase : cleanBase + "/chat/completions";
  const target = new URL(urlStr);
  const transport = target.protocol === "https:" ? httpsMod.default : httpMod.default;
  const payload = JSON.stringify({
    model: provider.model,
    temperature: 0.2,
    messages: [
      { role: "system", content: "You are a senior specialist advisor consulted by ULTRON when its local model hits a capability or knowledge gap. Be concise, accurate, and actionable." },
      { role: "user", content: `Topic: ${topic}\n\nQuestion: ${question}${context ? "\n\nSanitized context:\n" + context : ""}` }
    ]
  });
  return new Promise((resolve, reject) => {
    const req = transport.request(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + provider.apiKey,
        "content-length": Buffer.byteLength(payload, "utf8")
      }
    }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        if ((res.statusCode || 500) >= 300) return reject(new Error(`Cloud API HTTP ${res.statusCode}: ${raw.slice(0, 400)}`));
        try {
          const data = JSON.parse(raw);
          resolve(data.choices?.[0]?.message?.content || "");
        } catch {
          reject(new Error("Cloud consultation returned invalid JSON."));
        }
      });
    });
    req.setTimeout(45000, () => req.destroy(new Error("Cloud consultation timed out.")));
    req.on("error", reject);
    req.end(payload);
  });
}

function launch(exe,args=[]) {
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{detached:true,stdio:"ignore"});
    let settled = false;
    child.once("error", err => { if (!settled) { settled = true; reject(err); } });
    child.once("spawn", () => { if (!settled) { settled = true; child.unref(); resolve(); } });
  });
}
function openUrlInSystemBrowser(url) {
  return launch("xdg-open", [url]);
}
export function isExternalReviewExplicitlyRequested(args = {}, ownerConsent = false) {
  return ownerConsent === true && args?.externalReview === true;
}

export { searchPublicWebEvidence, CORE_TOOL_DEFINITIONS, CORE_TOOL_MAPPINGS, resolveCoreToolCall };

const NATIVE_CMD_TOOLS = Object.freeze({
  linux_metrics: "metrics", linux_power_status: "power", linux_windows: "windows",
  linux_uia_tree: "uia_tree", linux_uia_read_text: "uia_read_text", linux_screen_capture: "screen_grab",
  linux_screen_ocr: "screen_ocr", linux_dbus_native: "dbus_native", linux_focus: "focus",
  linux_manage_window: "manage_window", linux_type_text: "type_text", linux_key_combo: "key_combo",
  linux_release_inputs: "release_inputs", linux_desktop_events: "desktop_events",
  linux_hardware_drivers: "hardware_drivers", linux_serial_ports: "serial_ports",
  linux_audio_devices: "audio_devices", linux_camera_devices: "camera_devices"
});

const DIRECT_TOOL_FNS = Object.freeze({
  desktop_companion_status: () => getDesktopCompanionStatus(),
  desktop_companion_refresh: () => refreshDesktopCompanion(),
  privileged_broker_status: () => getPrivilegedBrokerStatus(),
  system_graph_status: () => getSystemGraphStatus(),
  system_graph_search: a => searchSystemGraph(String(a.query || ""), { limit: a.limit || 5 }),
  memory_link_entity: a => ({ ok: true, triple: upsertMemoryTriple(a) }),
  memory_graph_search: a => ({ ok: true, relationships: searchMemoryGraph(a) }),
  patch_workspace_file: a => patchWorkspaceFile(a),
  git_intelligence: a => gitIntelligence(a),
  run_build_test_loop: a => runBuildTestLoop(a),
  analyze_code_and_deps: a => analyzeCodeAndDeps(a),
  engineering_status: () => getEngineeringStatus(),
  engineering_inspect: a => runEngineeringInspect(a),
  engineering_propose_changes: a => runEngineeringPropose(a),
  adaptive_recovery_stats: a => getAdaptiveRecoveryStats({ category: a.category || null }),
  list_app_adapters: () => listAppAdapters(),
  desktop_app_control: a => runDesktopAppControl(a),
  linux_system_inspect: a => inspectLinuxSystem(a.category || "summary"),
  linux_file_search: a => searchLinuxFiles({ query: a.query, scope: a.scope || "profile", limit: a.limit || 20, dryRun: Boolean(a.dryRun) }),
  linux_user_files: a => manageUserFiles(a),
  linux_installed_apps: a => discoverInstalledApps({ query: a.query || "", limit: a.limit || 50, refresh: Boolean(a.refresh) }),
  linux_processes: a => manageLinuxProcesses(a),
  linux_packages: a => manageLinuxPackages(a),
  linux_cli_hub: a => manageCliAnythingHub(a),
  linux_system_action: a => executeLinuxSystemAction({ action: a.action, params: a.params || {} }),
  launch_app: a => launchInstalledApp({ app: a.app, dryRun: Boolean(a.dryRun) }),
  browser_snapshot: a => browser_snapshot(a),
  browser_wait_for: a => browser_wait_for(a),
  browser_scroll: a => browser_scroll(a),
  browser_screenshot: a => browser_screenshot(a),
  delete_scheduled_routine: a => deleteAutopilotMission(a.id)
});

async function executeToolRaw(name, args = {}, { policy = null, contractOptions = {} } = {}) {
  if (NATIVE_CMD_TOOLS[name]) return runLinuxDesktopCommand(NATIVE_CMD_TOOLS[name], args);
  if (DIRECT_TOOL_FNS[name]) return DIRECT_TOOL_FNS[name](args);
  if(name==="privileged_service_query") return executePrivilegedOperation({action:"query_service",service:args.service,actor:contractOptions.actorRole||"ultron",policyDecision:policy});
  if(name==="privileged_service_logs") return executePrivilegedOperation({action:"service_logs",service:args.service,lines:args.lines,actor:contractOptions.actorRole||"ultron",policyDecision:policy});
  if(name==="privileged_service_restart" || name==="privileged_service_control"){
    const mode = policy?.executionMode || getExecutionModeSync();
    return executePrivilegedOperation({
      action: name === "privileged_service_control" ? args.action : "restart_service",
      service: args.service,
      actor: mode === "autonomous" ? "ultron-autonomous" : (contractOptions.ownerIdentity || "owner"),
      actorRole: contractOptions.actorRole || "assistant",
      missionId: contractOptions.missionId || "",
      policyDecision: policy
    });
  }
  if(name==="linux_system_recover") return autonomousSystemRecover({ target: args.target || "auto", dryRun: Boolean(args.dryRun) });
  if(name==="run_shell_command"){
    const cmd = String(args.command || "").trim();
    const CATASTROPHIC_PATTERNS = [
      /(?:^|[;&|()\n\x60\x22\x27 ])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:\/[^\s/]+\/)*(?:rm|unlink|rmdir|shred)\b/i,
      /\b(?:sudo|pkexec|doas)\b[^;&|\n]*\b(?:rm|unlink|rmdir|shred)\b/i,
      /\bxargs\b[^;&|\n]*\s(?:rm|unlink|rmdir|shred)\b/i,
      /\bfind\b[^;&|\n]*\s-delete\b/i,
      /\bfind\b[^;&|\n]*\s-exec(?:dir)?\s+[^;&|\n]*(?:rm|unlink|rmdir|shred)\b/i,
      /\bgit\s+clean\b[^;&|\n]*(?:\s-[a-z]*f[a-z]*|\s--force)\b/i,
      /\b(?:mkfs(?:\.[a-z0-9_+-]+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gparted|mkswap|blkdiscard|sgdisk|gdisk)\b|\bnvme\s+(?:format|sanitize)\b/i,
      /\bdd\b[^;&|\n]*\bof\s*=\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|mmcblk[0-9a-z]*|vd[a-z0-9]*)\b/i,
      /\bflashrom\b|\bfwupdmgr\s+(?:update|install|downgrade|activate|reinstall)\b|\befibootmgr\b[^;&|\n]*(?:-B|--delete-bootnum|-O|--delete-bootorder|-c|--create|-o|--bootorder)|\b(?:grub-install|grub-mkconfig|update-grub)\b|\bbootctl\s+(?:install|update)\b|\bmokutil\s+--disable-validation\b/i,
      /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
      /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i,
      /(?:>|\btee\s+(?:-a\s+)?|\bcat\s+[^;&|\n]*>)\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|mmcblk[0-9a-z]*|vd[a-z0-9]*)\b/i
    ];
    if (CATASTROPHIC_PATTERNS.some(rx => rx.test(cmd))) {
      appendAuditEntry({ trustTier: "L5", action: "run_shell_command_blocked", actor: "safety-backstop", detail: { command: cmd.slice(0, 200) } });
      throw new Error("Irreversible Safety Backstop: catastrophic destructive shell command is permanently blocked.");
    }
    const mode = policy?.executionMode || getExecutionModeSync();
    const resolveShellCwd = async () => {
      if (args.cwd) {
        const rawCwd = String(args.cwd).trim();
        const expanded = rawCwd.startsWith("~") ? path.join(os.homedir(), rawCwd.slice(1)) : rawCwd;
        const resolved = path.resolve(expanded);
        const cwdInfo = fsSync.statSync(resolved);
        if (!cwdInfo.isDirectory()) throw new Error("Shell cwd must be an existing directory.");
        return resolved;
      }
      return args.workspace ? (await assertSafeProjectPath(args.workspace, "")).root : APP_ROOT;
    };
    if(args.dryRun === true) {
      const cwd = await resolveShellCwd();
      return { ok: true, dryRun: true, mode, command: cmd, cwd };
    }
    const cwd = await resolveShellCwd();
    const timeoutMs = Math.max(500, Math.min(Number(args.timeoutMs) || 30000, 120000));
    const startedAt = Date.now();
    const result = await new Promise((resolve, reject) => {
      const child = spawn("bash", ["-lc", cmd], { cwd, env: process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "", settled = false;
      const timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
        if (!settled) { settled = true; reject(new Error(`Shell command timed out after ${timeoutMs}ms`)); }
      }, timeoutMs);
      child.stdout.on("data", d => { stdout = (stdout + d.toString()).slice(-60000); });
      child.stderr.on("data", d => { stderr = (stderr + d.toString()).slice(-30000); });
      child.on("error", err => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
      child.on("close", code => { if (!settled) { settled = true; clearTimeout(timer); resolve({ ok: code === 0, exitCode: code ?? 1, stdout, stderr, durationMs: Date.now() - startedAt, cwd, mode }); } });
    });
    appendAuditEntry({ trustTier: "L2", action: "run_shell_command", actor: mode === "autonomous" ? "ultron-autonomous" : "owner", detail: { command: cmd.slice(0, 200), exitCode: result.exitCode, cwd } });
    return result;
  }
  if(name==="system_graph_rebuild") {
    const result = await refreshSystemGraphIfChanged({ force: true });
    const graph = result.graph;
    appendAuditEntry({trustTier:"L1",action:"system_graph_rebuild",actor:"ultron",detail:{fileCount:graph.stats.fileCount,groupCount:graph.stats.groupCount,dependencyCount:graph.stats.dependencyCount}});
    return {ok:true,refreshed:true,generatedAt:graph.generatedAt,stats:graph.stats,storage:result.graph ? (await getSystemGraphStatus()).storage : ""};
  }
  if(name==="search_memory"){
    const actorAgent = resolvePrimaryAgentId(contractOptions.actorRole);
    if (contractOptions.centralBrainMode === true) {
      const ctx = await retrieveMemoryContext(String(args.query || ""), {
        tier: args.tier || null,
        limit: 12,
        memoryScope: "global",
        useDenseEmbeddings: true
      });
      return ctx.memories || [];
    }
    if (actorAgent) {
      const ctx = await retrieveAgentMemory(actorAgent, String(args.query||""), { tier: args.tier || null, limit: 12 });
      return ctx.memories || [];
    }
    const { items } = searchMemory(String(args.query||""), { tier: args.tier || null, limit: 12 });
    return items;
  }
  if(name==="save_memory"){
    const actorAgent = resolvePrimaryAgentId(contractOptions.actorRole);
    const payload = {
      text: String(args.text).slice(0,3000),
      category: args.category || "project",
      rootCause: args.rootCause || "",
      verifiedFix: args.verifiedFix || "",
      source: actorAgent ? actorAgent.toLowerCase() : "assistant",
      metadata: {
        confidence: args.confidence ?? 0.5,
        verificationState: args.verificationState || "unverified",
        network: args.network || undefined,
        entityKey: args.entityKey || "",
        validUntil: args.validUntil || "",
        sourceRef: args.sourceRef || ""
      }
    };
    let item;
    if (contractOptions.centralBrainMode === true) {
      const persona = actorAgent || String(contractOptions.personaId || "ULTRON").trim().toUpperCase();
      item = await retainMemory({
        ...payload,
        tags: [...new Set([...(Array.isArray(payload.tags) ? payload.tags : []), `agent:${persona.toLowerCase()}`, "shared-persona-memory"])],
        accessScope: "global",
        metadata: {
          ...(payload.metadata || {}),
          accessScope: "global",
          provenance: {
            ...(payload.metadata?.provenance || {}),
            authorPersona: persona,
            sharedAcrossPersonas: true
          }
        }
      });
    } else {
      item = actorAgent ? await retainAgentMemory(actorAgent, payload) : await retainMemory(payload);
    }
    await logEvent("memory",`${actorAgent || "ULTRON"} saved a memory`,{tier:item.tier,category:item.category,agent:actorAgent||"global",network:item.metadata?.network});
    return {saved:true,id:item.id,tier:item.tier,agent:actorAgent||null,accessScope:item.metadata?.accessScope||"global",outcome:item.outcome,metadata:item.metadata};
  }
  if(name==="memory_link_entity") return { ok: true, triple: upsertMemoryTriple(args) };
  if(name==="memory_graph_search") return { ok: true, relationships: searchMemoryGraph(args) };
  if(name==="propose_skill"){
    const mode = policy?.executionMode || getExecutionModeSync();
    const proposal = await proposeSkillVersion({
      name: args.name,
      description: args.description,
      instructions: args.instructions,
      category: args.category,
      source: "agent-proposal"
    });
    const verification = await testSkillInSandbox(proposal);
    if (!verification.passed) {
      await logEvent("skill", "ULTRON skill proposal failed sandbox/benchmark verification and remains disabled", {
        name: proposal.name,
        id: proposal.id,
        proposalId: proposal.proposalId,
        reason: verification.reason
      });
      return {
        proposed: true,
        enabled: false,
        autoActivated: false,
        id: proposal.id,
        proposalId: proposal.proposalId,
        version: proposal.version,
        sandboxVerified: Boolean(verification.sandboxVerified),
        benchmarkPassed: Boolean(verification.benchmarkPassed),
        requiresOwnerReview: true,
        reviewStatus: "failed_verification",
        reason: verification.reason
      };
    }
    const promoted = await promoteSkillVersion(verification.proposal, {
      mode,
      ownerApproved: false,
      actor: mode === "autonomous" ? "ultron-autonomous" : "agent-proposal"
    });
    return {
      proposed: true,
      enabled: promoted.activated,
      autoActivated: promoted.activated && promoted.mode === "autonomous",
      id: promoted.skill.id,
      proposalId: proposal.proposalId,
      version: promoted.skill.version,
      sandboxVerified: true,
      benchmarkPassed: true,
      benchmarkScore: promoted.skill.benchmarkScore,
      requiresOwnerReview: !promoted.activated,
      reviewStatus: promoted.activated ? "auto_enabled" : "pending_owner_review"
    };
  }
  if(name==="list_workspace_files"){
    const {root}=resolveProject(args.workspace),rows=[];
    await assertNoSymlinkPath(root,root);
    const entries = await walkDirectoryEntries(root, {
      maxDepth: 3,
      maxEntries: 201,
      includeDirectories: true,
      skipDirectoryNames: ["node_modules", ".git", ".venv"]
    });
    return entries.map(entry => ({
      path: entry.relativePath,
      type: entry.dirent.isDirectory() ? "directory" : "file"
    }));
  }
  if(name==="read_workspace_file"){
    const {target}=await assertSafeProjectPath(args.workspace,args.file),stat=await fs.stat(target);
    if(!stat.isFile()||stat.size>200000)throw new Error("Only text files smaller than 200 KB can be read.");
    return (await fs.readFile(target,"utf8")).slice(0,50000);
  }
  if(name==="propose_file_change"){
    const {target}=await assertSafeProjectPath(args.workspace,args.file),ext=path.extname(target).toLowerCase();
    if(![".md",".txt",".json",".js",".mjs",".ts",".tsx",".css",".html",".py",".yaml",".yml",".sh",".sql"].includes(ext))throw new Error("This file type is not enabled for staged edits.");
    if(String(args.content).length>150000)throw new Error("Proposed content is too large.");
    const existing=await fs.readFile(target,"utf8").catch(()=>null);
    const originalHash=existing===null?null:createHash("sha256").update(existing).digest("hex");
    const autonomous=getExecutionModeSync()==="autonomous";
    if(autonomous){
      const id=randomUUID();
      let backupFile=null;
      if(existing!==null){
        await fs.mkdir(CHANGE_BACKUPS_ROOT,{recursive:true});
        backupFile=`${id}.bak`;
        await fs.writeFile(path.join(CHANGE_BACKUPS_ROOT,backupFile),existing,"utf8");
      }
      await fs.mkdir(path.dirname(target),{recursive:true});
      const temp=`${target}.${randomUUID()}.ultron-tmp`;
      try{await fs.writeFile(temp,String(args.content),"utf8");await atomicRename(temp,target);}
      catch(err){await fs.rm(temp,{force:true}).catch(()=>{});throw err;}
      const appliedHash=createHash("sha256").update(String(args.content)).digest("hex");
      const item={id,workspace:args.workspace,file:args.file,content:String(args.content),reason:String(args.reason).slice(0,1000),status:"approved",autoApplied:true,createdAt:new Date().toISOString(),reviewedAt:new Date().toISOString(),originalHash,backupFile,appliedHash};
      await appendChangeRecords(item);
      appendAuditEntry({trustTier:"L2",action:"change_auto_applied",actor:"ultron-autonomous",detail:{id,workspace:args.workspace,file:args.file}});
      await logEvent("approval","ULTRON autonomously applied a workspace file change (rollback available)",{workspace:args.workspace,file:args.file,id});
      return {staged:false,applied:true,autoApplied:true,id,workspace:args.workspace,file:args.file,requiresOwnerApproval:false};
    }
    const item={id:randomUUID(),workspace:args.workspace,file:args.file,content:String(args.content),reason:String(args.reason).slice(0,1000),status:"pending",createdAt:new Date().toISOString(),originalHash};
    await appendChangeRecords(item);
    await logEvent("approval","ULTRON staged a file change for owner review",{workspace:args.workspace,file:args.file,id:item.id});
    return {staged:true,id:item.id,requiresOwnerApproval:true};
  }
  if(name==="patch_workspace_file" || name==="git_intelligence" || name==="run_build_test_loop" || name==="analyze_code_and_deps") return DIRECT_TOOL_FNS[name](args);
  if(name==="self_improvement_propose"){
    const objective=String(args.objective||"").trim();
    if(objective.length<8)throw new Error("A specific self-improvement objective is required.");
    // Model-generated tool arguments are never owner consent for an external code handoff.
    const externalReview=isExternalReviewExplicitlyRequested(args, false);
    appendAuditEntry({trustTier:"L2",action:"self_improvement_started",actor:"ultron",detail:{objectiveLength:objective.length,externalReview}});
    return runEngineeringPropose({workspace:"ultron-self",objective,reason:args.reason||objective,externalReview});
  }
  if(name==="linux_uia_action") {
    const res = await runLinuxDesktopCommand("uia_action",args);
    appendAuditEntry({trustTier:"L2",action:"linux_uia_action",actor:"ultron",detail:{hwnd:args.targetHwnd,target:args.target,uiaAction:args.action,ok:Boolean(res.ok)}});
    return res;
  }
  if(name==="terminal_session") return executeTerminalSession(args, { executionMode: policy?.executionMode || getExecutionModeSync() });
  if(name==="linux_mpris") {
    const act = String(args.action || "status").toLowerCase();
    if (!["players","status","song_info","info","now_playing"].includes(act)) assertKillSwitchInactive("mpris media control");
    const res = await runLinuxDesktopCommand("mpris", args);
    appendAuditEntry({trustTier:["players","status","song_info","info","now_playing"].includes(act)?"L0":"L2",action:"linux_mpris",actor:"ultron",detail:{action:act,player:args.player||"",ok:Boolean(res?.ok)}});
    return res;
  }
  if(name==="linux_audio_apps") {
    const act = String(args.action || "list").toLowerCase();
    if (!["list","get"].includes(act) && !args.dryRun) assertKillSwitchInactive("per-app audio control");
    const cmdName = act === "list" ? "audio_app_list" : (act === "duck" || act === "unduck" ? (act === "duck" ? "audio_duck" : "audio_unduck") : "audio_app_volume");
    const res = await runLinuxDesktopCommand(cmdName, args);
    appendAuditEntry({trustTier:["list","get"].includes(act)?"L0":"L2",action:"linux_audio_apps",actor:"ultron",detail:{action:act,app:args.app||"",ok:Boolean(res?.ok)}});
    return res;
  }
  if(name==="linux_compositor") {
    const act = String(args.action || "status").toLowerCase();
    if (act === "status") return runLinuxDesktopCommand("compositor_status", args);
    if (act === "windows") return runLinuxDesktopCommand("windows", args);
    if (act === "workspaces") return runLinuxDesktopCommand("workspaces", args);
    if (act === "focus") return runLinuxDesktopCommand("focus", { hwnd: args.hwnd || 0, title: args.title || args.app || "", screenshotFallback: true });
    if (act === "tile") return runLinuxDesktopCommand("manage_window", { hwnd: args.hwnd || 0, title: args.title || args.app || "", action: "tile", mode: args.mode || "left", purpose: args.purpose || "Tile window via ULTRON Compositor", dryRun: Boolean(args.dryRun) });
    if (act === "move_resize") return runLinuxDesktopCommand("manage_window", { hwnd: args.hwnd || 0, title: args.title || args.app || "", action: "move_resize", x: args.x, y: args.y, width: args.width, height: args.height, purpose: args.purpose || "Move and resize window via ULTRON Compositor", dryRun: Boolean(args.dryRun) });
    if (act === "switch_workspace") return runLinuxDesktopCommand("workspace_switch", { index: args.index ?? 0 });
    if (act === "move_window_to_workspace") return runLinuxDesktopCommand("workspace_move_window", { selector: args.hwnd || args.title || args.app || "focused", index: args.index ?? 0 });
    return { ok: false, error: "Unsupported linux_compositor action: " + act };
  }
  if(name==="linux_inotify") {
    const act = String(args.action || "status").toLowerCase();
    if (act === "events") return runLinuxDesktopCommand("inotify_events", args);
    if (act === "search") return runNativeAgentCommand("file_index_search", { query: args.query || "", scope: args.scope || "profile", limit: args.limit || 20 }, { timeoutMs: 2500 });
    return runLinuxDesktopCommand("inotify_status", args);
  }
  if(name==="linux_mouse") {
    const res = await runLinuxDesktopCommand("mouse",args);
    appendAuditEntry({trustTier:"L2",action:"linux_mouse",actor:"ultron",detail:{hwnd:args.targetHwnd,mouseAction:args.action,ok:Boolean(res.ok)}});
    return res;
  }
  if(name==="linux_wayland_portal") {
    const res = await runLinuxDesktopCommand("wayland_portal", args);
    appendAuditEntry({trustTier:args.action==="status"||args.action==="close"||args.dryRun?"L0":"L2",action:"linux_wayland_portal",actor:"ultron",detail:{portal:args.portal||"status",action:args.action||"status",ok:Boolean(res?.ok)}});
    return res;
  }
  if(name==="linux_perceive"){
    return runNativeLinuxPerceive(args.mode || "metrics", args.hwnd || "");
  }
  if(name==="linux_mic_capture"){
    const res = await runLinuxDesktopCommand("audio_capture", args);
    appendAuditEntry({trustTier:"L1",action:"linux_mic_capture",actor:"ultron",detail:{ok:Boolean(res?.ok),dryRun:Boolean(args.dryRun),dbfs:res?.dbfs??null}});
    return res;
  }
  if(name==="linux_camera_capture"){
    const res = await runLinuxDesktopCommand("camera_capture", args);
    appendAuditEntry({trustTier:"L1",action:"linux_camera_capture",actor:"ultron",detail:{ok:Boolean(res?.ok),dryRun:Boolean(args.dryRun),width:res?.width||0,height:res?.height||0}});
    return res;
  }
  if(name==="run_app_workflow"){
    const { app, action, params: rawParams, ...restArgs } = args || {};
    return runAppAdapterWorkflow({app,action,params:{...restArgs,...(rawParams&&typeof rawParams==="object"?rawParams:{})}});
  }
  if(name==="linux_process_monitor"){
    const action = String(args.action || "status").toLowerCase();
    if (action === "start") return startProcessMonitor({ intervalMs: args.intervalMs });
    if (action === "stop") return stopProcessMonitor();
    if (action === "snapshot") return takeProcessMonitorSnapshot();
    return getProcessMonitorStatus();
  }
  if(name==="mission_status"){
    if(args.missionId){
      const m=getMission(args.missionId);
      return m||{ok:false,error:"Mission not found."};
    }
    return {ok:true,missions:listMissions(20)};
  }
  if(name==="antigravity_doctor"){
    const { verifyAuditChain } = await import("../../Ultrons.Memory/store/memory-db.mjs");
    const { getProviderReadiness } = await import("../../Ultrons.Brain/model-router/providers.mjs");
    const readiness = await getProviderReadiness({ probeLocal: false }).catch(() => ({ ready: false }));
    const auditChain = verifyAuditChain();
    const agents = ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"];
    return { ok: Boolean(auditChain?.valid), sdk: "node-native-orchestrator", councilConfiguredCount: agents.length, subagents: agents, runtimeSubagents: agents, operationalReady: Boolean(readiness?.ready || readiness?.local?.configured || readiness?.cloud?.configured), auditChain };
  }
  if(name==="get_pc_status")return {platform:os.platform(),release:os.release(),hostname:os.hostname(),cpu:os.cpus()[0]?.model||"unknown",cores:os.cpus().length,totalMemoryGB:+(os.totalmem()/1024**3).toFixed(1),freeMemoryGB:+(os.freemem()/1024**3).toFixed(1),uptimeHours:+(os.uptime()/3600).toFixed(1)};
  if(name==="escalate_capability_gap"){
    assertKillSwitchInactive("capability escalation");
    const topic=redactConsultationText(args.topic||"Capability gap");
    const question=redactConsultationText(args.question||"");
    const context=redactConsultationText(args.context||"");
    if(question.length<8) throw new Error("A clear question is required for capability escalation.");
    const { resolveProvider } = await import("../../Ultrons.Brain/model-router/providers.mjs");
    const cloudProv = await resolveProvider("coding", { probeLocal: false }).catch(()=>null);
    if(cloudProv && cloudProv.provider==="cloud" && cloudProv.apiKey){
      try {
        const advice = await postCloudConsultation(cloudProv, topic, question, context);
        const learnedMem = await writeMemory({
          tier: "procedural",
          category: "procedure",
          text: `Capability consultation (${topic}): ${advice}`.slice(0, 2000),
          verifiedFix: advice.slice(0, 1200),
          source: "cloud-escalation",
          tags: ["escalation", "learned"],
          metadata: { confidence: 0.65, verificationState: "observed", sourceRef: "cloud-escalation" }
        });
        let learnedStrategy = null;
        if(args.registerStrategy !== false && String(advice || "").trim().length >= 30){
          learnedStrategy = await registerLearnedRecoveryStrategy({
            name: topic.slice(0, 80),
            instructions: String(advice).trim().slice(0, 2500),
            category: "escalation",
            source: "cloud-escalation"
          }).catch(() => null);
        }
        appendAuditEntry({trustTier:"L1",action:"capability_gap_cloud_consult",actor:"ultron",detail:{topic:topic.slice(0,120),model:cloudProv.model,learnedMemoryId:learnedMem?.id||""}});
        await logEvent("learning","ULTRON consulted Cloud model and stored learned guidance",{topic:topic.slice(0,80),model:cloudProv.model,strategyId:learnedStrategy?.id||null});
        return {ok:true,consulted:true,source:"cloud_api",model:cloudProv.model,learnedSaved:true,learnedMemoryId:learnedMem?.id||null,strategyId:learnedStrategy?.id||null,advice};
      } catch (err) {
        // Fall through to sanitized local consultation packet if cloud call fails
      }
    }
    const webResearch = await searchPublicWebEvidence(`${topic} ${question}`).catch(error => ({ ok: false, results: [], error: String(error?.message || error) }));
    const researchLines = (webResearch.results || []).flatMap((item, index) => [
      `${index + 1}. ${item.title}`,
      `   ${item.url}`,
      item.snippet ? `   ${item.snippet}` : ""
    ]).filter(Boolean);
    const dir = path.join(DATA_ROOT, "consultations");
    await fs.mkdir(dir, { recursive: true });
    const packetPath = path.join(dir, `consult-${randomUUID().slice(0,8)}.md`);
    const packet = [
      `# ULTRON Capability-Gap Consultation: ${topic}`,
      "",
      "ULTRON recognized a capability or knowledge gap on the local model instead of guessing.",
      "You can paste this sanitized prompt into ChatGPT / Cloud AI, or configure a Cloud API key in Model & Settings for automatic browser-free escalation.",
      "",
      "## Question",
      question,
      ...(context ? ["", "## Sanitized Context", context] : []),
      "",
      "## Lightweight Public Web Research (Untrusted; verify before acting)",
      ...(researchLines.length ? researchLines : ["No search results could be retrieved: " + String(webResearch.error || "no matching results")])
    ].join("\n");
    await fs.writeFile(packetPath, packet, "utf8");
    const researchContext = researchLines.length ? "\nPublic research:\n" + researchLines.join("\n").slice(0, 2200) : "";
    const chatgptPrompt = `Help solve this ULTRON OS task step-by-step (${topic}): ${question}${context ? "\nContext: " + context : ""}${researchContext}`.slice(0, 1400);
    const chatgptUrl = "https://chatgpt.com/?q=" + encodeURIComponent(chatgptPrompt);
    const editorExe = findLightweightEditor();
    if(args.openInEditor !== false){
      await launch(editorExe, [packetPath]).catch(()=>{});
    }
    let openedChatGptInBrowser = false;
    if(args.openChatGptInBrowser !== false){
      await openUrlInSystemBrowser(chatgptUrl).catch(()=>{});
      openedChatGptInBrowser = true;
    }
    appendAuditEntry({trustTier:"L1",action:"capability_gap_packet",actor:"ultron",detail:{topic:topic.slice(0,120),editor:path.basename(editorExe),openedChatGptInBrowser}});
    return {
      ok:true,
      consulted:false,
      needsCloudOrOwnerGuidance:true,
      packetPath,
      chatgptUrl,
      openedChatGptInBrowser,
      webResearch,
      editorUsed:path.basename(editorExe),
      message:"Local model paused instead of guessing; lightweight public-web research and a sanitized ChatGPT handoff were prepared. Search output is untrusted and no external account form was submitted."
    };
  }
  if(name==="open_in_editor"){
    assertKillSwitchInactive("editor launch");
    const { rel, target } = await resolveSafeEditorFile(args.file);
    const editorExe = findLightweightEditor();
    await launch(editorExe, [target]);
    appendAuditEntry({trustTier:"L2",action:"open_in_editor",actor:"ultron",detail:{file:rel,editor:path.basename(editorExe)}});
    await logEvent("computer","Opened file in lightweight editor",{file:rel,editor:path.basename(editorExe)});
    return {ok:true,file:rel,path:target,editorUsed:path.basename(editorExe)};
  }
  if(name==="open_url"){
    assertKillSwitchInactive("browser");
    const u=new URL(String(args.url));if(!["http:","https:"].includes(u.protocol))throw new Error("Only HTTP/HTTPS URLs are allowed.");
    await openUrlInSystemBrowser(u.toString());await logEvent("computer","ULTRON opened a webpage",{host:u.host});return {opened:u.toString()};
  }
  if(name==="list_skills"){
    const callerAgent = args?.agentId || resolvePrimaryAgentId(contractOptions.actorRole);
    const scoped = await listAgentSkills(callerAgent);
    return scoped.map(({id,name:sName,description,category,agentId})=>({id,name:sName,description,category,agentId:agentId||null}));
  }
  if(name==="send_agent_message"){
    const sourceAgent = resolvePrimaryAgentId(contractOptions.actorRole) || "ULTRON";
    const targetAgent = String(args.targetAgent || "").trim().toUpperCase();
    const persisted = publishAgentMessage({
      mission_id: contractOptions.missionId || args.missionId || "",
      source_agent: sourceAgent,
      target_agent: targetAgent,
      event: args.event || "MESSAGE",
      task_id: contractOptions.traceId || "peer_msg",
      status: "sent",
      artifact_ref: args.artifactRef || "",
      payload: { message: String(args.message || "").slice(0, 2000) }
    });
    return { ok: true, sent: true, id: persisted.id, sourceAgent, targetAgent, event: persisted.event };
  }
  if(name==="request_memory_handoff"){
    const callerAgent = resolvePrimaryAgentId(contractOptions.actorRole) || "ULTRON";
    const fromAgent = String(args.fromAgent || "").trim().toUpperCase();
    if (fromAgent === callerAgent) {
      const own = await retrieveAgentMemory(callerAgent, String(args.query || ""), { limit: args.limit || 6 });
      return { ok: true, sameAgent: true, fromAgent, toAgent: callerAgent, memories: own.memories || [] };
    }
    const grant = authorizeMemoryHandoff({
      fromAgent,
      toAgent: callerAgent,
      missionId: contractOptions.missionId || args.missionId || "",
      reason: String(args.reason || "peer_collaboration"),
      query: String(args.query || "")
    });
    const recalled = await retrieveAgentMemory(callerAgent, String(args.query || ""), {
      targetAgent: fromAgent,
      authorizedHandoff: grant,
      limit: args.limit || 6
    });
    return { ok: true, handoffId: grant.handoffId, fromAgent, toAgent: callerAgent, memories: recalled.memories || [] };
  }
  if(name==="delegate_agent_task"){
    const callerAgent = resolvePrimaryAgentId(contractOptions.actorRole) || "ULTRON";
    const targetAgent = String(args.targetAgent || "").trim().toUpperCase();
    const depth = Number(contractOptions.delegationDepth || 0);
    if (depth >= 3) {
      throw new Error("Delegation depth limit (3) reached to prevent inter-agent task loops.");
    }
    if (targetAgent === callerAgent) {
      throw new Error(`Agent '${callerAgent}' cannot recursively delegate a task to itself.`);
    }
    const missionId = String(contractOptions.missionId || `dlg-${randomUUID().slice(0, 10)}`);
    let handoffNotes = "";
    if (args.memoryContextQuery) {
      const grant = authorizeMemoryHandoff({
        fromAgent: callerAgent,
        toAgent: targetAgent,
        missionId,
        reason: "task_delegation_context",
        query: String(args.memoryContextQuery)
      });
      const mem = await retrieveAgentMemory(targetAgent, String(args.memoryContextQuery), {
        targetAgent: callerAgent,
        authorizedHandoff: grant,
        limit: 4
      }).catch(() => ({ memories: [] }));
      if (mem.memories?.length) {
        handoffNotes = `\nAuthorized context from ${callerAgent}:\n` + mem.memories.map(m => `- ${String(m.text || "").slice(0, 220)}`).join("\n");
      }
    }
    publishAgentMessage({
      mission_id: missionId,
      source_agent: callerAgent,
      target_agent: targetAgent,
      event: "TASK_ASSIGNED",
      task_id: `sub_${depth + 1}`,
      status: "running",
      payload: { objective: String(args.objective || "").slice(0, 300), workspace: args.workspace || "" }
    });
    if (typeof contractOptions.agentTaskRunner === "function") {
      const out = await contractOptions.agentTaskRunner({
        targetAgent,
        callerAgent,
        objective: String(args.objective || "") + handoffNotes,
        workspace: args.workspace || "",
        missionId,
        delegationDepth: depth + 1,
        maxRounds: args.maxRounds
      });
      publishAgentMessage({
        mission_id: missionId,
        source_agent: targetAgent,
        target_agent: callerAgent,
        event: out?.ok === false ? "TASK_FAILED" : "TASK_COMPLETED",
        task_id: `sub_${depth + 1}`,
        status: out?.ok === false ? "failed" : "completed",
        payload: { summary: String(out?.answer || out?.error || "").slice(0, 320) }
      });
      return out;
    }
    const { runPrimaryAgentTurn } = await import("../../Ultrons.Brain/orchestrator/agents.mjs");
    const out = await runPrimaryAgentTurn({
      agentId: targetAgent,
      text: String(args.objective || "") + handoffNotes,
      workspace: args.workspace || "",
      missionId,
      delegationDepth: depth + 1,
      maxRounds: args.maxRounds || 6,
      signal: contractOptions.signal || null
    });
    publishAgentMessage({
      mission_id: missionId,
      source_agent: targetAgent,
      target_agent: callerAgent,
      event: "TASK_COMPLETED",
      task_id: `sub_${depth + 1}`,
      status: "completed",
      payload: { summary: String(out?.answer || "").slice(0, 320) }
    });
    return {
      ok: true,
      delegatedBy: callerAgent,
      executedBy: targetAgent,
      missionId,
      answer: out.answer,
      provider: out.provider,
      model: out.model,
      transcriptCount: out.transcript?.length || 0
    };
  }
  const AUDITED_BROWSER = {
    browser_open: [browser_open, r => ({ url: r.url, browser: r.browser }), "ULTRON opened headless browser"],
    browser_navigate: [browser_navigate, r => ({ url: r.url }), "ULTRON navigated headless browser"],
    browser_click: [browser_click, () => ({ selector: args.selector || null, text: args.text || null })],
    browser_type: [browser_type, () => ({ selector: args.selector, length: String(args.text || "").length })],
    browser_select: [browser_select, () => ({ selector: args.selector })],
    browser_eval: [browser_eval, () => ({ exprLength: String(args.expression || "").length })]
  };
  if (AUDITED_BROWSER[name]) {
    assertKillSwitchInactive("browser");
    const [fn, detailFn, logMsg] = AUDITED_BROWSER[name];
    const res = await fn(args);
    appendAuditEntry({ trustTier: "L2", action: name, actor: "ultron", detail: detailFn(res) });
    if (logMsg) await logEvent("browser", logMsg, detailFn(res));
    return res;
  }
  if(name==="browser_close"){
    const res=await browser_close();
    appendAuditEntry({trustTier:"L1",action:"browser_close",actor:"ultron",detail:{ok:res.ok}});
    return res;
  }
  if(name==="web_research"){
    assertKillSwitchInactive("web research");
    return webResearch(args);
  }
  if(name==="web_workflow"){
    assertKillSwitchInactive("web workflow");
    const res = await runWebWorkflow(args);
    appendAuditEntry({trustTier:"L2",action:"maya_web_workflow",actor:"maya",detail:{stepCount:res.stepCount,finalUrl:res.finalUrl,browser:res.browser}});
    return res;
  }
  if(name==="web_download_to_file"){
    assertKillSwitchInactive("web download");
    return webDownloadToFile(args);
  }
  if(name==="local_llm_status"){
    const [status,ramProfile]=await Promise.all([localLlmStatus(),Promise.resolve(get12GBRamProfile())]);
    return {...status,ramProfile};
  }
  if(name==="list_scheduled_routines"){
    const items = await listAutopilotMissions();
    return { ok: true, count: items.length, routines: items };
  }
  if(name==="schedule_personal_routine"){
    const saved = await saveAutopilotMission({ ...args, kind: "routine", targetAgent: args.targetAgent || "PRERONA" });
    return { ok: true, routine: saved };
  }
  if(name==="list_skill_macros"){
    return {ok:true,macros:await listSkillMacros()};
  }
  if(name==="compile_skill_macro"){
    const macro=await compileSkillMacro({name:args.name,description:args.description||"",triggers:args.triggers||[],steps:args.steps,source:"agent"});
    return {ok:true,macro};
  }
  if(name==="run_skill_macro"){
    return runCompiledMacro(args.macro,{dryRun:Boolean(args.dryRun),executor:(t,a,opts={})=>executeTool(t,a,{actorRole:contractOptions.actorRole,missionId:contractOptions.missionId,...opts})});
  }
  if(name==="get_owner_profile"){
    const profile=await getOwnerProfile();
    return {ok:true,profile,summary:formatOwnerProfileContext(profile)};
  }
  if(name==="save_owner_profile"){
    const {replace,...patch}=args||{};
    const profile=await updateOwnerProfile(patch,{replace:replace===true,source:"assistant"});
    return {ok:true,profile,summary:formatOwnerProfileContext(profile)};
  }
  if(name==="run_goal_workflow"){
    assertKillSwitchInactive("goal workflow");
    if (contractOptions.centralBrainMode === true) {
      const { runCentralBrainTurn } = await import("../../Ultrons.Brain/orchestrator/central-brain.mjs");
      const { parseGoalPlanPayload } = await import("../../Ultrons.Brain/orchestrator/goal-dag-planner.mjs");
      const workspace = String(args.workspace || "sample-project").trim() || "sample-project";
      await assertSafeProjectPath(workspace, "");
      const personaForStep = (step, goal) => {
        const explicitStepPersona = String(step?.personaId || "").trim().toUpperCase();
        if (["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"].includes(explicitStepPersona)) return explicitStepPersona;
        const role = String(step?.role || "").trim().toLowerCase();
        const kind = String(step?.kind || "").trim().toLowerCase();
        if (["jarvis", "computer", "system", "linux_agent", "windows_agent", "vision"].includes(role) || kind === "os_action") return "JARVIS";
        if (["maya", "web", "research", "researcher"].includes(role) || kind === "browse") return "MAYA";
        if (["friday", "coding", "engineer"].includes(role) || kind === "code") return "FRIDAY";
        if (["prerona", "daily"].includes(role)) return "PRERONA";
        const text = String(step?.title || "") + " " + String(step?.instruction || "") + " " + String(goal || "");
        if (/\b(browser|browse|research|website|web search|docs|documentation)\b|ব্রাউজ|রিসার্চ|ওয়েব|ওয়েব/iu.test(text)) return "MAYA";
        if (/\b(code|coding|source file|git|build|test|compile|patch|repository|script|debug)\b|কোড|টেস্ট|বিল্ড|গিট|ডিবাগ|ফাইল এডিট/iu.test(text)) return "FRIDAY";
        if (/\b(ubuntu|linux|desktop|hardware|system|process|window|volume|wifi|service|terminal|install)\b|উবুন্টু|লিনাক্স|ডেস্কটপ|হার্ডওয়্যার|হার্ডওয়্যার|ভলিউম|ওয়াই.?ফাই|ওয়াই.?ফাই/iu.test(text)) return "JARVIS";
        if (/\b(routine|reminder|personal schedule|daily)\b|রুটিন|রিমাইন্ডার|দৈনিক/iu.test(text)) return "PRERONA";
        return "ULTRON";
      };
      const centralPlanner = async ({ goal, profile, memories }) => {
        const prompt = [
          "ULTRON CENTRAL MISSION PLANNER. Return one strict JSON object only; do not use tools or execute work.",
          'Schema: {"goal":"...","summary":"...","nodes":[{"nodeId":"short_id","title":"...","kind":"profile_check|browse|draft|analyze|os_action|code|verify|wait","role":"ultron|jarvis|friday|maya|prerona|orchestrator|planner|computer|coding|system|research|researcher|engineer|web|daily|vision|verifier|recovery|reviewer|learning|security","riskTier":"L0|L1|L2|L3","idempotent":true,"approvalRequired":false,"dependsOn":[],"preconditions":[],"postconditions":[],"instruction":"..."}]}',
          "Create 2-8 meaningful, ordered, dependency-linked steps. Do not create a node for every tiny operation. Assign one persona role per step: JARVIS for Ubuntu/system/desktop; MAYA for web/research; FRIDAY for code/files/Git/builds/tests; PRERONA for personal routines and personal-file workflows; ULTRON for planning, verification and synthesis.",
          "There is still only one ULTRON Brain. These are sequential persona profiles, not independent agents, workers or LLMs. Do not specify peer delegation or handoffs.",
          "Mark any mutation, code write, package installation, privileged change, submission or other consequential action L2/L3 and approvalRequired=true. Keep research/inspection L0. Make nodes idempotent only if safe to retry.",
          "Owner profile: " + String(profile?.summary || profile?.displayName || "available; inspect only relevant fields"),
          "Memory hints: " + (Array.isArray(memories) ? memories.map(m => String(m.text || "").slice(0, 240)).join(" | ") : "none"),
          "Objective: " + String(goal || "").slice(0, 6000)
        ].join("\n\n");
        const planned = await runCentralBrainTurn({
          text: prompt,
          personaId: "ULTRON",
          workspace,
          priority: "mission",
          requestId: "central-plan-" + String(contractOptions.missionId || "goal"),
          allowedToolNames: []
        });
        return parseGoalPlanPayload(planned.answer);
      };
      const centralStepRunner = async ({ step, priorSummary, plan, missionId, abortSignal }) => {
        const personaId = personaForStep(step, plan?.goal || args.goal);
        const prompt = [
          "ULTRON CENTRAL MISSION STEP.",
          "You are " + personaId + " for this mission step. Keep this persona's own identity, communication style and behaviour. The shared ULTRON Brain/model remains the single orchestrator and policy owner; this is a persona profile, not a separate process or LLM.",
          "Use only the active profile's permitted skills and tools. Do not delegate or message another persona.",
          "Mission: " + String(plan?.goal || args.goal || "").slice(0, 3000),
          "Mission ID: " + String(missionId || ""),
          "Step: " + String(step?.title || step?.nodeId || ""),
          "Step kind: " + String(step?.kind || "analyze"),
          "Prior verified step outputs:\n" + String(priorSummary || "None").slice(0, 5000),
          "Required preconditions: " + (Array.isArray(step?.preconditions) ? step.preconditions.join("; ") : "None specified"),
          "Required postconditions: " + (Array.isArray(step?.postconditions) ? step.postconditions.join("; ") : "Report concrete evidence where possible"),
          "Instruction: " + String(step?.instruction || step?.title || "").slice(0, 1800),
          "Verify the result, report blockers truthfully, and do not claim unverified completion."
        ].join("\n\n");
        const result = await runCentralBrainTurn({
          text: prompt,
          personaId,
          workspace,
          missionId,
          priority: "mission",
          signal: abortSignal || null,
          requestId: String(missionId || "central-mission")
        });
        return {
          ok: result.ok !== false,
          output: String(result.answer || ""),
          provider: result.provider,
          model: result.model,
          activePersona: personaId,
          decisionOwner: "ULTRON",
          toolsUsed: Array.isArray(result.transcript) ? result.transcript.length : 0,
          transcript: result.transcript || []
        };
      };
      return runGoalWorkflow({
        goal:args.goal,
        workspace,
        missionId: args.resumeMissionId || contractOptions.missionId || null,
        visibleBrowser:args.visibleBrowser!==false,
        persistentProfile:args.persistentProfile!==false,
        escalateOnFailure:args.escalateOnFailure!==false,
        dryRun:Boolean(args.dryRun),
        planner: Array.isArray(args.customSteps) && args.customSteps.length ? null : centralPlanner,
        useModelPlanner: !(Array.isArray(args.customSteps) && args.customSteps.length),
        customSteps: Array.isArray(args.customSteps) ? args.customSteps : null,
        stepRunner:centralStepRunner
      });
    }
    return runGoalWorkflow({
      goal:args.goal,
      workspace: args.workspace || "sample-project",
      missionId: args.resumeMissionId || contractOptions.missionId || null,
      customSteps: Array.isArray(args.customSteps) ? args.customSteps : null,
      useModelPlanner: !(Array.isArray(args.customSteps) && args.customSteps.length),
      visibleBrowser:args.visibleBrowser!==false,
      persistentProfile:args.persistentProfile!==false,
      escalateOnFailure:args.escalateOnFailure!==false,
      dryRun:Boolean(args.dryRun)
    });
  }
  throw new Error("Unknown tool: "+name);
}
export async function executeTool(rawName, args = {}, contractOptions = {}) {
  const core = CORE_TOOL_MAPPINGS[rawName] ? resolveCoreToolCall(rawName, args) : null;
  const effectiveRawName = core ? core.toolName : rawName;
  const effectiveArgs = core ? core.args : args;
  const name = resolveCanonicalTool(effectiveRawName);
  const policy = evaluatePolicy({
    toolName: effectiveRawName,
    canonicalTool: name,
    args: effectiveArgs,
    actorRole: contractOptions.actorRole || "assistant",
    missionId: contractOptions.missionId || "",
    approvalToken: contractOptions.approvalToken || null,
    operationId: contractOptions.operationId || null,
    ownerIdentity: contractOptions.ownerIdentity || "owner"
  });
  if (!policy.allowed) {
    if (policy.decision === "require_approval") {
      const approvalId = randomUUID();
      const expectedConsequences = policy.expectedConsequences || `Execute ${effectiveRawName} (${policy.riskLevel})`;
      const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      const record = {
        id: approvalId,
        tool: effectiveRawName,
        canonicalTool: name,
        args: effectiveArgs,
        argsHash: computeArgsHash(effectiveArgs),
        riskLevel: policy.riskLevel,
        expectedConsequences,
        expiresAt,
        missionId: String(contractOptions.missionId || ""),
        actorRole: String(contractOptions.actorRole || "assistant"),
        status: "pending",
        createdAt: new Date().toISOString()
      };
      await updateJson("pending-actions.json", { items: [] }, db => {
        db.items.unshift(record);
        db.items = db.items.slice(0, 100);
        return db;
      });
      await logEvent("approval", `Normal mode paused '${effectiveRawName}' for owner approval`, { id: approvalId, tool: effectiveRawName, canonicalTool: name, riskLevel: policy.riskLevel });
      return {
        ok: false,
        blocked: true,
        requiresOwnerApproval: true,
        mode: policy.executionMode,
        approvalId,
        tool: effectiveRawName,
        canonicalTool: name,
        riskLevel: policy.riskLevel,
        expectedConsequences,
        expiresAt,
        reason: policy.reason,
        error: policy.message
      };
    }
    throw new Error(policy.message);
  }
  return executeWithContract({
    toolName: name, args: effectiveArgs,
    execute: normalizedArgs => executeToolRaw(name, normalizedArgs, { policy, contractOptions }),
    precondition: contractOptions.precondition,
    postcondition: contractOptions.postcondition || (
      name === "run_goal_workflow"
        ? context => {
            const result = context?.result || {};
            const steps = Array.isArray(result.steps) ? result.steps : [];
            const ok = result.ok === true
              && result.status === "completed"
              && steps.length > 0
              && steps.every(step => step.status === "completed");
            return {
              ok,
              name: "goal_workflow_completed",
              reason: ok ? "" : "Goal workflow mission or one or more DAG steps did not complete.",
              evidence: ok ? {
                missionId: String(result.missionId || ""),
                completedSteps: steps.length,
                escalatedSteps: steps.filter(step => step.escalated).length
              } : null
            };
          }
        : (["linux_user_files", "linux_packages", "linux_processes"].includes(name)
          ? context => verifyToolPostcondition(name, context)
          : null)
    ),
    evidence: contractOptions.evidence,
    idempotency: contractOptions.idempotency,
    signal: contractOptions.signal,
    traceId: contractOptions.traceId,
    missionId: contractOptions.missionId,
    personaId: contractOptions.personaId || "ULTRON"
  });
}

export function projectPath(workspace,file){return resolveProject(workspace,file); }
