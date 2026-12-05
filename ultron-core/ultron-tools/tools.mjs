import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readJson, updateJson, APP_ROOT, DATA_ROOT, WORKSPACE_ROOT, logEvent, assertNoSymlinkPath, resolveSafeProject as resolveProject, assertSafeProjectPath } from "../ultron-memory/store.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";
import { writeMemory, searchMemory, upsertMemoryTriple, searchMemoryGraph, getOwnerProfile, updateOwnerProfile, formatOwnerProfileContext } from "../ultron-memory/memory-gateway.mjs";
import { runGoalWorkflow } from "../ultron-orchestrator/goal-workflow.mjs";
import { getSystemGraphStatus, searchSystemGraph, refreshSystemGraphIfChanged } from "../ultron-knowledge/system-graph.mjs";
import { syncWithHermes, syncHermesMemory } from "../ultron-memory/hermes-sync.mjs";
import { getEngineeringStatus, runEngineeringInspect, runEngineeringPropose } from "../../ultron-engines/ultron-code-engine/bridge.mjs";
import { runNativeWindowsPerceive, runWindowsDesktopCommand, runAntigravityCli, AGY_PYTHON_EXE } from "./native-and-agy.mjs";
import { listAppAdapters, runAppAdapterWorkflow, findNotepadPlusPlusExe, findLightweightEditor } from "../ultron-app-adapters/adapters.mjs";
import { runDesktopAppControl } from "../ultron-app-adapters/desktop-control.mjs";
import { SYSTEM_CATEGORIES, inspectWindowsSystem, executeWindowsSystemAction, searchWindowsFiles } from "../ultron-system/windows-manager.mjs";
import { manageUserFiles, discoverInstalledApps, launchInstalledApp, manageWindowsProcesses, manageWingetApps, manageCliAnythingHub } from "../ultron-system/daily-os-tools.mjs";
import { getMission, listMissions } from "../ultron-missions/mission-supervisor.mjs";
import {
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_click,
  browser_type,
  browser_screenshot,
  browser_eval,
  browser_close
} from "./browser-automation.mjs";
import { localLlmStatus, get8GBRamProfile } from "../../ultron-engines/ultron-local-llm/index.mjs";
import { analyzeDesktopWithMirage, getMirageStatus } from "../ultron-desktop/mirage-client.mjs";
import { getDesktopCompanionStatus, refreshDesktopCompanion } from "../ultron-desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../ultron-system/privileged-broker.mjs";
import { getProcessMonitorStatus, takeProcessMonitorSnapshot, startProcessMonitor, stopProcessMonitor } from "../ultron-system/process-monitor.mjs";
import { executePrivilegedOperation } from "../ultron-system/privileged-operations.mjs";
import { getAdaptiveRecoveryStats, registerLearnedRecoveryStrategy } from "../ultron-orchestrator/adaptive-recovery.mjs";
import { compileSkillMacro, listSkillMacros, runCompiledMacro } from "../ultron-skill-macros/macro-compiler.mjs";
import { executeWithContract } from "./execution-contract.mjs";
import { verifyToolPostcondition } from "./postcondition-verifiers.mjs";

export const toolDefinitions = [
  { type:"function", function:{ name:"system_graph_status", description:"Inspect the persistent ULTRON System Brain Graph, indexing freshness, subsystem counts and architecture artifact paths.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"system_graph_search", description:"Search linked ULTRON subsystem notes and retrieve relevant source files, entry points, capabilities and dependencies for a task. Notes are structural hints; verify live state before acting.", parameters:{type:"object",properties:{query:{type:"string",minLength:2,maxLength:500},limit:{type:"integer",minimum:1,maximum:12}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"system_graph_rebuild", description:"Refresh ULTRON's persistent source architecture graph and linked subsystem notes. Scans only allowlisted source/document files and excludes secrets, runtime state and large binaries.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_companion_status", description:"Inspect whether ULTRON's user-session Desktop Companion is running, which native bridge is available, and when its last safe telemetry heartbeat succeeded.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_companion_refresh", description:"Refresh read-only Desktop Companion telemetry for the current interactive Windows session. This does not capture screenshots or perform input actions.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_broker_status", description:"Check whether the separate ACL-protected ULTRON Privileged OS Broker service is installed, connected and reporting its allowlisted capabilities. Read-only.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_service_query", description:"Query the live state of an allowlisted Windows service through the LocalSystem Broker. Read-only; services are restricted to Spooler, BITS, W32Time, Dnscache, EventLog, MpsSvc and WinDefend.", parameters:{type:"object",properties:{service:{type:"string",enum:["Spooler","BITS","W32Time","Dnscache","EventLog","MpsSvc","WinDefend"]}},required:["service"],additionalProperties:false} } },
  { type:"function", function:{ name:"search_memory", description:"Search the user's 5-tier ULTRON memory (personal, episodic, semantic, procedural, failure) via FTS5 full-text index.", parameters:{type:"object",properties:{query:{type:"string"},tier:{type:"string",enum:["personal","episodic","semantic","procedural","failure"]}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"save_memory", description:"Save a concise useful fact, pattern, or failure lesson through ULTRON's unified memory gateway with confidence and verification metadata.", parameters:{type:"object",properties:{text:{type:"string"},category:{type:"string",enum:["personal","project","preference","procedure","episodic","semantic","procedural","failure"]},rootCause:{type:"string"},verifiedFix:{type:"string"},confidence:{type:"number",minimum:0,maximum:1},verificationState:{type:"string",enum:["unverified","observed","verified","rejected","superseded"]},sourceRef:{type:"string"}},required:["text","category"],additionalProperties:false} } },
  { type:"function", function:{ name:"memory_link_entity", description:"Create or update a knowledge-graph triple supported by a memory record or source reference. Use stable entity names and a snake_case predicate.", parameters:{type:"object",properties:{subject:{type:"string",minLength:1,maxLength:500},predicate:{type:"string",pattern:"^[a-z][a-z0-9_:.\\-/]{0,63}$"},object:{type:"string",minLength:1,maxLength:500},confidence:{type:"number",minimum:0,maximum:1},verificationState:{type:"string",enum:["unverified","observed","verified","rejected","superseded"]},sourceMemoryId:{type:"string"},sourceRef:{type:"string"}},required:["subject","predicate","object"],additionalProperties:false} } },
  { type:"function", function:{ name:"memory_graph_search", description:"Search ULTRON's memory entity/relation graph. Only observed or verified triples are returned by default.", parameters:{type:"object",properties:{entity:{type:"string"},predicate:{type:"string"},includeUnverified:{type:"boolean"},limit:{type:"integer",minimum:1,maximum:200}},additionalProperties:false} } },
  { type:"function", function:{ name:"propose_skill", description:"Propose a reusable skill based on a successful repeatable workflow. The skill is created disabled and must be enabled by the owner.", parameters:{type:"object",properties:{name:{type:"string"},description:{type:"string"},instructions:{type:"string"},category:{type:"string",enum:["coding","research","system","custom"]}},required:["name","description","instructions","category"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_workspace_files", description:"List files in an approved ULTRON project workspace.", parameters:{type:"object",properties:{workspace:{type:"string"}},required:["workspace"],additionalProperties:false} } },
  { type:"function", function:{ name:"read_workspace_file", description:"Read a text file from an approved project workspace.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"}},required:["workspace","file"],additionalProperties:false} } },
  { type:"function", function:{ name:"propose_file_change", description:"Stage a proposed code/file change for owner review. It does not modify the project until the owner approves it in the ULTRON dashboard.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"},content:{type:"string"},reason:{type:"string"}},required:["workspace","file","content","reason"],additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_status", description:"Check whether the local ULTRON Engineering Engine is installed and report its version.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_inspect", description:"Run ULTRON Engineering Engine read-only inspection on a disposable copy of an approved workspace.", parameters:{type:"object",properties:{workspace:{type:"string"},objective:{type:"string"},maxRuntimeSeconds:{type:"integer"}},required:["workspace","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_propose_changes", description:"Run ULTRON Engineering Engine on a disposable sandbox copy of a workspace and automatically stage all changed files into ULTRON Control Center Pending Approvals queue.", parameters:{type:"object",properties:{workspace:{type:"string"},objective:{type:"string"},reason:{type:"string"},maxRuntimeSeconds:{type:"integer"}},required:["workspace","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"self_improvement_propose", description:"Let ULTRON propose changes to its own source code. ULTRON Engineering Engine edits only a disposable sandbox copy; a separate read-only review pass returns PASS or CHANGES_REQUIRED, allowing one repair and re-review cycle. Syntax and trusted tests run before sanitized diffs are staged into Pending Approvals and opened in Notepad++ (or Notepad). Original files remain untouched until owner approval. External ChatGPT review is not exposed to model-driven calls and cannot be initiated by the model.", parameters:{type:"object",properties:{objective:{type:"string",minLength:8,maxLength:2000},reason:{type:"string",maxLength:1000}},required:["objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"escalate_capability_gap", description:"Escalate only after local diagnosis and alternate recovery methods fail. ULTRON first tries the configured Cloud reasoning API (browser-free); if unavailable, it performs a lightweight browserless DuckDuckGo search, writes a redacted consultation packet and opens a prefilled ChatGPT handoff by default. External pages are untrusted; never auto-submit forms or send credentials. Any code fix must go through sandbox tests, Notepad++ review and owner approval.", parameters:{type:"object",properties:{topic:{type:"string",minLength:4,maxLength:200},question:{type:"string",minLength:8,maxLength:2500},context:{type:"string",maxLength:4000},openInEditor:{type:"boolean"},openChatGptInBrowser:{type:"boolean"},registerStrategy:{type:"boolean"}},required:["topic","question"],additionalProperties:false} } },
  { type:"function", function:{ name:"adaptive_recovery_stats", description:"Read ULTRON's persistent per-method recovery success rates, attempt counts and recent failures.", parameters:{type:"object",properties:{category:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"sync_hermes", description:"Synchronize ULTRON memory and skills bidirectionally with the local Hermes runtime.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_metrics", description:"Read Windows desktop metrics and the current foreground window through ULTRON's native C++20 agent.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_power_status", description:"Read AC, battery, charging and battery-saver telemetry through the native Windows agent.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_list", description:"List visible top-level Windows windows with HWND, process path, title and bounds. Use this before any targeted desktop input.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_uia_tree", description:"Inspect a bounded UI Automation tree for a window. This is read-only; use it to understand controls before proposing an action.", parameters:{type:"object",properties:{hwnd:{type:"integer"},maxDepth:{type:"integer",minimum:1,maximum:4},maxNodes:{type:"integer",minimum:1,maximum:120}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_uia_read_text", description:"Read visible non-password text or control value from a window via UI Automation TextPattern/ValuePattern.", parameters:{type:"object",properties:{hwnd:{type:"integer"},target:{type:"string"},maxChars:{type:"integer",minimum:1,maximum:20000}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_uia_action", description:"Interact semantically with a visible window UI element via UIA patterns (invoke, toggle, select, expand, collapse, set_text) without needing mouse clicks.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},target:{type:"string"},action:{type:"string",enum:["auto","invoke","toggle","select","expand","collapse","set_text"]},value:{type:"string",maxLength:2000},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","target","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_screen_capture", description:"Capture the current desktop or a specific window (when hwnd is set) to a local BMP under ULTRON's private data directory and verify rendered pixel content.", parameters:{type:"object",properties:{hwnd:{type:"integer"}},additionalProperties:false} } },
  { type:"function", function:{ name:"mirage_analyze_desktop", description:"Run ULTRON's dedicated Cactus Mirage object detector. If hwnd is omitted, ULTRON first selects the current visible foreground window; set hwnd to 0 explicitly to capture the whole desktop. Returns only detected object labels, bounding boxes and confidence scores. It does not perform OCR, read UI text, reason about intent, or perform UI actions; use Windows UI Automation for text and control semantics.", parameters:{type:"object",properties:{hwnd:{type:"integer"},timeoutMs:{type:"integer",minimum:5000,maximum:90000}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_focus", description:"Focus a visible window by HWND or title. This is a normal user-session action and is blocked by ULTRON's emergency kill-switch.", parameters:{type:"object",properties:{hwnd:{type:"integer"},title:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_manage_window", description:"Minimize, maximize, restore or move/resize a visible user window by HWND. Closing windows is intentionally not exposed for unattended execution.", parameters:{type:"object",properties:{hwnd:{type:"integer"},action:{type:"string",enum:["minimize","maximize","restore","move_resize"]},x:{type:"integer"},y:{type:"integer"},width:{type:"integer"},height:{type:"integer"},purpose:{type:"string",minLength:8,maxLength:300}},required:["hwnd","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_type_text", description:"Type ordinary non-sensitive text into a verified foreground application window. First call windows_list and use its HWND; shell/terminal, registry editor, Task Manager and installer targets are blocked. Never use this for passwords, payments, messages, external submissions, or privileged commands.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},text:{type:"string",maxLength:1200},purpose:{type:"string",minLength:8,maxLength:300}},required:["targetHwnd","text","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_key_combo", description:"Send an allowlisted shortcut or hardware KEYEVENTF_SCANCODE hold (with durationMs 50-4000) to the verified foreground window. Includes common editing/navigation shortcuts such as CTRL+A/C/S/Z/Y/F/L/N/O, CTRL+TAB, SHIFT+TAB, CTRL+HOME/END, ALT+LEFT/RIGHT, ALT+TAB, arrows, SPACE and F5.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},combo:{type:"string"},durationMs:{type:"integer",minimum:0,maximum:4000},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","combo","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_mouse", description:"Perform bounded SendInput mouse move, click, double_click, right_click, scroll_up, scroll_down, hold (durationMs 50-4000), or drag (endX, endY, steps) strictly inside a verified foreground window's bounds.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},x:{type:"integer"},y:{type:"integer"},endX:{type:"integer"},endY:{type:"integer"},steps:{type:"integer",minimum:2,maximum:20},durationMs:{type:"integer",minimum:50,maximum:4000},action:{type:"string",enum:["move","click","left_click","double_click","right_click","scroll_up","scroll_down","drag","hold"]},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","x","y","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_release_inputs", description:"Emergency fail-safe: immediately release any held keyboard keys or mouse left button tracked by ULTRON (never blocked by kill-switch).", parameters:{type:"object",properties:{trackedOnly:{type:"boolean"},target:{type:"string",maxLength:32}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_perceive", description:"Read basic native Windows perception modes through the C++20 engine. Clipboard access is deliberately blocked for privacy.", parameters:{type:"object",properties:{mode:{type:"string",enum:["metrics","power","windows","hardware-drivers","audio-devices","camera-devices","uia-tree","uia-read-text"]},hwnd:{type:"integer"}},required:["mode"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_hardware_drivers", description:"Query Windows Plug-and-Play device drivers directly via native C++20 SetupAPI/CfgMgr32 (Camera, Audio, Display, Bluetooth, HID, Net, Battery) with driver provider, version, INF, and status.", parameters:{type:"object",properties:{filter:{type:"string",maxLength:64},maxDevices:{type:"integer",minimum:1,maximum:250}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_serial_ports", description:"Read-only inventory of serial COM ports via native Windows SetupAPI. Identifies connected USB-serial devices such as Arduino and ESP32 by port name, hardware ID, driver and device status. It does not write to the port or toggle GPIO.", parameters:{type:"object",properties:{maxPorts:{type:"integer",minimum:1,maximum:128}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_audio_devices", description:"Enumerate Windows audio hardware endpoints (microphones and speakers) directly via native C++20 WASAPI with driver mix format (sample rate, channels, bits per sample) and state.", parameters:{type:"object",properties:{flow:{type:"string",enum:["all","capture","render"]}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_mic_capture", description:"Sample live audio directly from the hardware microphone driver via native C++20 WASAPI (returns RMS, peak, dBFS, sample rate; optional WAV capture).", parameters:{type:"object",properties:{deviceIndex:{type:"integer",minimum:-1,maximum:32},durationMs:{type:"integer",minimum:50,maximum:5000},saveWav:{type:"boolean"},dryRun:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_camera_devices", description:"Enumerate hardware camera/webcam drivers directly via native C++20 Windows Media Foundation.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_camera_capture", description:"Capture a verified BMP frame directly from a hardware camera driver via native C++20 Media Foundation IMFSourceReader.", parameters:{type:"object",properties:{deviceIndex:{type:"integer",minimum:0,maximum:16},timeoutMs:{type:"integer",minimum:500,maximum:15000},dryRun:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"list_app_adapters", description:"List registered common Windows application profiles and the universal HWND-targeted 2D UIA/keyboard/mouse control capabilities available to other visible apps.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"run_app_workflow", description:"Run workflow: calculator(calculate+expression), browser(discover_browsers, open_url_visible+url, youtube_play+query), settings(list_pages).", parameters:{type:"object",properties:{app:{type:"string",enum:["notepad","notepad++","explorer","edge","chrome","firefox","browser","settings","calculator"]},action:{type:"string",enum:["calculate","discover_browsers","open_url_visible","youtube_play","open_file_and_verify","inspect_window","list_workspace_dir","create_folder_and_verify","open_folder","research_url","navigate_active","list_pages","open_page"]},expression:{type:"string"},url:{type:"string"},browser:{type:"string"},query:{type:"string"},page:{type:"string"},params:{type:"object",properties:{expression:{type:"string"},url:{type:"string"},browser:{type:"string"},query:{type:"string"},page:{type:"string"}}}},required:["app","action"],additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_app_control", description:"Universal 2D Windows GUI control for any visible application window. First use windows_list or app matching to identify one unique target. Inspect UIA tree/read text/capture, then use semantic UIA actions or bounded keyboard/mouse. Requires a verified targetHwnd or unique registered app match; ambiguous matches are rejected. Mutating actions require purpose, honor the kill-switch/input lock/foreground checks, and return a post-action window check. Does not bypass app security boundaries.", parameters:{type:"object",properties:{app:{type:"string"},targetHwnd:{type:"integer"},titleContains:{type:"string",maxLength:160},action:{type:"string",enum:["inspect","uia_tree","read_text","capture","focus","minimize","maximize","restore","uia_action","type_text","key_combo","mouse"]},element:{type:"string",maxLength:200},uiaAction:{type:"string",enum:["auto","invoke","toggle","select","expand","collapse","set_text"]},value:{type:"string",maxLength:2000},text:{type:"string",maxLength:1200},combo:{type:"string"},mouseAction:{type:"string",enum:["move","click","left_click","double_click","right_click","scroll_up","scroll_down","drag","hold"]},x:{type:"integer"},y:{type:"integer"},endX:{type:"integer"},endY:{type:"integer"},steps:{type:"integer",minimum:2,maximum:20},durationMs:{type:"integer",minimum:50,maximum:4000},purpose:{type:"string",minLength:8,maxLength:300},maxDepth:{type:"integer",minimum:1,maximum:4},maxNodes:{type:"integer",minimum:1,maximum:120},maxChars:{type:"integer",minimum:1,maximum:20000},includeCapture:{type:"boolean"},dryRun:{type:"boolean"},verifyAfter:{type:"boolean"},verifyElement:{type:"string",maxLength:200}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_system_inspect", description:"Inspect typed Windows 11 system inventory (display, audio, network, bluetooth, power, storage, applications, startup, services, security, updates, devices, peripherals, session_health, os_events, search_index) using built-in Windows APIs only.", parameters:{type:"object",properties:{category:{type:"string",enum:["summary",...SYSTEM_CATEGORIES]}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_file_search", description:"Search indexed files across user profile folders using Windows built-in Search Index (WSearch Search.CollatorDSO SystemIndex) with built-in .NET directory fallback and zero external tools.", parameters:{type:"object",properties:{query:{type:"string",minLength:1,maxLength:120},scope:{type:"string",enum:["profile","desktop","documents","downloads","ultron"]},limit:{type:"integer",minimum:1,maximum:50},dryRun:{type:"boolean"}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_user_files", description:"Manage daily files inside Desktop, Downloads, or Documents (roots, list, info, read_text, mkdir, copy, move, rename, or Recycle Bin trash).", parameters:{type:"object",properties:{action:{type:"string",enum:["roots","list","info","read_text","mkdir","copy","move","rename","trash"]},scope:{type:"string",enum:["desktop","downloads","documents"]},path:{type:"string",maxLength:260},destScope:{type:"string",enum:["desktop","downloads","documents"]},destPath:{type:"string",maxLength:260},filter:{type:"string",maxLength:100},overwrite:{type:"boolean"},limit:{type:"integer",minimum:1,maximum:200},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_installed_apps", description:"List or search safe installed Windows desktop and Store applications beyond the core presets.", parameters:{type:"object",properties:{query:{type:"string",maxLength:120},limit:{type:"integer",minimum:1,maximum:100},refresh:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_processes", description:"Monitor running Windows processes (sort by memory/cpu/name/pid) or safely close/stop non-critical user-session processes.", parameters:{type:"object",properties:{action:{type:"string",enum:["list","stop"]},query:{type:"string",maxLength:120},sortBy:{type:"string",enum:["memory","cpu","name","pid"]},limit:{type:"integer",minimum:1,maximum:100},pid:{type:"integer"},name:{type:"string",maxLength:120},purpose:{type:"string",maxLength:300},force:{type:"boolean"},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_process_monitor", description:"Inspect and control ULTRON background duplicate-process watcher for OpenTTD and Adobe apps. It polls every 15 seconds and logs duplicate instances.", parameters:{type:"object",properties:{action:{type:"string",enum:["status","snapshot","start","stop"]},intervalMs:{type:"integer",minimum:15000,maximum:120000}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_winget", description:"Check winget status, search/list/inspect packages, view upgrades, or install/upgrade packages by exact ID (user scope default; uninstall is blocked).", parameters:{type:"object",properties:{action:{type:"string",enum:["status","list","search","upgrades","show","install","upgrade","open_store"]},query:{type:"string",maxLength:100},id:{type:"string",maxLength:120},scope:{type:"string",enum:["user","machine"]},limit:{type:"integer",minimum:1,maximum:50},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_cli_hub", description:"Browse local/registry CLI-Anything software harnesses (GIMP, Blender, Shotcut, Audacity, etc.) and safely install verified local harnesses into ULTRON's Python venv.", parameters:{type:"object",properties:{action:{type:"string",enum:["status","local_harnesses","list","search","info","install"]},query:{type:"string",maxLength:100},name:{type:"string",maxLength:64},limit:{type:"integer",minimum:1,maximum:100},dryRun:{type:"boolean"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_system_action", description:"Execute a typed, allowlisted Windows user-session system or voice operation (audio_volume, set_power_scheme, restore_power_scheme, network_dns_probe, storage_temp_preview, open_settings_page, voice_speak, voice_listen_once, launch_voice_access).", parameters:{type:"object",properties:{action:{type:"string",enum:["audio_volume","set_power_scheme","restore_power_scheme","network_dns_probe","storage_temp_preview","open_settings_page","voice_speak","voice_listen_once","launch_voice_access"]},params:{type:"object"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"mission_status", description:"Inspect persistent Task DAG missions, checkpoints, and crash-recovery reconciliation status.", parameters:{type:"object",properties:{missionId:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"antigravity_doctor", description:"Inspect the Google Antigravity SDK 8-member council, safety policies, audit chain, and provider readiness.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"get_pc_status", description:"Read basic PC health information such as operating system, RAM, CPU and uptime.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"launch_app", description:"Open an allowlisted preset (notepad, notepad++, calculator, explorer, edge, chrome, vscode, paint) or any safe installed Windows application by name.", parameters:{type:"object",properties:{app:{type:"string",minLength:1,maxLength:160},dryRun:{type:"boolean"}},required:["app"],additionalProperties:false} } },
  { type:"function", function:{ name:"open_in_editor", description:"Open an allowlisted ULTRON configuration, skill, rule, or workspace file in the lightweight editor (Notepad++ preferred) for owner inspection/editing.", parameters:{type:"object",properties:{file:{type:"string",minLength:1,maxLength:260}},required:["file"],additionalProperties:false} } },
  { type:"function", function:{ name:"open_url", description:"Open a user-requested HTTP or HTTPS webpage in the default browser.", parameters:{type:"object",properties:{url:{type:"string"}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_skills", description:"List enabled ULTRON skills and their descriptions.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_open", description:"Open a CDP browser session (Edge/Chrome) in headless or visible persistent-profile mode with strict HTTP/HTTPS URL validation.", parameters:{type:"object",properties:{url:{type:"string"},visible:{type:"boolean"},persistentProfile:{type:"boolean"},profileName:{type:"string",maxLength:48},timeoutMs:{type:"integer",minimum:1000,maximum:60000}},additionalProperties:false} } },
  { type:"function", function:{ name:"get_owner_profile", description:"Read the owner's structured profile (skills, experience, target roles, location, work mode, resume highlights) for job search and personalized workflows.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"save_owner_profile", description:"Create or update the owner's structured profile (name, headline, location, summary, experienceYears, skills, targetRoles, preferredLocations, workMode, languages, education, projects, resumeHighlights).", parameters:{type:"object",properties:{name:{type:"string"},headline:{type:"string"},location:{type:"string"},summary:{type:"string"},experienceYears:{type:"number"},skills:{type:"array",items:{type:"string"}},targetRoles:{type:"array",items:{type:"string"}},preferredLocations:{type:"array",items:{type:"string"}},workMode:{type:"string",enum:["remote","hybrid","onsite","any"]},languages:{type:"array",items:{type:"string"}},education:{type:"string"},projects:{type:"array",items:{type:"string"}},resumeHighlights:{type:"array",items:{type:"string"}},replace:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"run_goal_workflow", description:"Decompose a high-level goal (e.g. find best jobs, build tailored profile, research & compare) into small checkpointed DAG steps, execute them sequentially with visible browser support, and automatically escalate via escalate_capability_gap if blocked.", parameters:{type:"object",properties:{goal:{type:"string",minLength:5,maxLength:6000},visibleBrowser:{type:"boolean"},persistentProfile:{type:"boolean"},escalateOnFailure:{type:"boolean"},dryRun:{type:"boolean"}},required:["goal"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_navigate", description:"Navigate the active headless browser session to an HTTP/HTTPS URL.", parameters:{type:"object",properties:{url:{type:"string"},timeoutMs:{type:"integer",minimum:1000,maximum:60000}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_snapshot", description:"Extract a structured snapshot of text, links, and form fields from the active browser page.", parameters:{type:"object",properties:{maxTextLength:{type:"integer",minimum:10,maximum:100000},maxLinks:{type:"integer",minimum:1,maximum:500},maxFields:{type:"integer",minimum:1,maximum:200}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_click", description:"Click an element in the active browser page by CSS selector, visible text, or coordinates.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},x:{type:"number"},y:{type:"number"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_type", description:"Type text into an input or textarea element matched by CSS selector in the active browser page.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},clear:{type:"boolean"}},required:["selector","text"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_screenshot", description:"Capture a screenshot (PNG/JPEG/WEBP) of the active browser page.", parameters:{type:"object",properties:{format:{type:"string",enum:["png","jpeg","webp"]},quality:{type:"integer",minimum:1,maximum:100},fullPage:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_eval", description:"Evaluate a JavaScript expression in the active browser page context.", parameters:{type:"object",properties:{expression:{type:"string"}},required:["expression"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_close", description:"Close the active headless browser session and clean up temporary browser state.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"local_llm_status", description:"Inspect local OpenAI-compatible LLM servers (Ollama, llama.cpp), installed GGUF models, and 8 GB RAM profile.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"mujoco_render", description:"Check MuJoCo headless renderer readiness or render RGB/depth/segmentation frames via ultron-engines/ultron-mujoco-engine/renderer.py.", parameters:{type:"object",properties:{mode:{type:"string",enum:["status","render"]},width:{type:"integer",minimum:64,maximum:1920},height:{type:"integer",minimum:64,maximum:1080},camera:{type:"string"},outputPath:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"list_skill_macros", description:"List compiled deterministic zero-LLM skill macros and their latency stats.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"compile_skill_macro", description:"Compile a verified repeatable sequence of safe desktop/system tools into a zero-LLM deterministic macro.", parameters:{type:"object",properties:{name:{type:"string"},description:{type:"string"},triggers:{type:"array",items:{type:"string"}},steps:{type:"array",items:{type:"object"}}},required:["name","steps"],additionalProperties:false} } },
  { type:"function", function:{ name:"run_skill_macro", description:"Execute a compiled deterministic skill macro with zero LLM inference calls.", parameters:{type:"object",properties:{macro:{type:"string"},dryRun:{type:"boolean"}},required:["macro"],additionalProperties:false} } }
];

export { assertSafeProjectPath };

const SELF_EDITABLE_ROOTS = Object.freeze(["ultron-core", "ultron-apps/ultron-control-center", "ultron-engines", "ultron-tests"]);
const SELF_EDITABLE_EXTENSIONS = new Set([".md", ".txt", ".json", ".js", ".mjs", ".ts", ".tsx", ".css", ".html", ".py", ".yaml", ".yml", ".ps1", ".sql"]);

export async function assertSafeSelfEditPath(file) {
  const rel = String(file || "").replace(/\\/g, "/").trim();
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Self-edit path must be a clean relative source path.");
  }
  if (!SELF_EDITABLE_ROOTS.some(root => rel === root || rel.startsWith(root + "/"))) {
    throw new Error("Self-edit is restricted to ultron-core/, ultron-apps/ultron-control-center/, ultron-engines/ and ultron-tests/.");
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
const EDITOR_ALLOWED_ROOTS = Object.freeze(["ultron-core", "ultron-apps", "ultron-engines", "ultron-skills", "ultron-config", "ultron-workspaces/projects", "ultron-tests"]);
const EDITOR_ALLOWED_TOP_FILES = new Set(["AGENT_MEMORY.md", "MEMORY.md", "ARCHITECTURE.md", "README.md", "requirements.txt", "package.json"]);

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
    const child=spawn(exe,args,{detached:true,stdio:"ignore",windowsHide:true});
    let settled = false;
    child.once("error", err => { if (!settled) { settled = true; reject(err); } });
    child.once("spawn", () => { if (!settled) { settled = true; child.unref(); resolve(); } });
  });
}
function assertKillSwitchInactive(scope="automation") {
  if (fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error(`ULTRON emergency kill-switch is active; ${scope} actions are blocked.`);
  }
}
function isPathInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}
async function resolveMujocoOutputPath(requestedPath) {
  const capturesDir = path.join(DATA_ROOT, "captures");
  await fs.mkdir(capturesDir, { recursive: true });
  if (!requestedPath) {
    return path.join(capturesDir, `mujoco-${Date.now()}-${randomUUID()}.png`);
  }
  const raw = String(requestedPath).trim();
  if (!raw || path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.split(/[\\/]/).some(x => x === "..")) {
    throw new Error("outputPath must be a relative path inside workspaces or captures.");
  }
  const workspacesRoot = path.join(APP_ROOT, "ultron-workspaces");
  const candidate = path.resolve(workspacesRoot, raw);
  if (!isPathInside(workspacesRoot, candidate)) {
    throw new Error("outputPath escapes workspaces directory.");
  }
  const ext = path.extname(candidate).toLowerCase();
  if (![".png", ".ppm"].includes(ext)) {
    throw new Error("outputPath must end with .png or .ppm.");
  }
  await fs.mkdir(path.dirname(candidate), { recursive: true });
  return candidate;
}
function runPythonArgs(args = [], timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!fsSync.existsSync(AGY_PYTHON_EXE)) {
      reject(new Error("Python venv not found: " + AGY_PYTHON_EXE));
      return;
    }
    const child = spawn(AGY_PYTHON_EXE, args, {
      cwd: APP_ROOT,
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("Python process timed out after " + timeoutMs + " ms"));
    }, timeoutMs);
    child.stdout.on("data", d => { stdout += d.toString(); });
    child.stderr.on("data", d => { stderr += d.toString(); });
    child.on("error", err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}
const MUJOCO_PY_HELPER = `
import json, os, sys
from pathlib import Path
root = Path(sys.argv[1])
mode = sys.argv[2]
sys.path.insert(0, str(root / "ultron-engines" / "ultron-mujoco-engine"))
import mujoco
import numpy as np
import renderer as rmod

if mode == "status":
    spec = rmod.build_scene_spec(offwidth=64, offheight=64)
    model = spec.compile()
    print(json.dumps({
        "ok": True,
        "mode": "status",
        "mujocoVersion": getattr(mujoco, "__version__", "unknown"),
        "numpyVersion": getattr(np, "__version__", "unknown"),
        "backend": os.environ.get("MUJOCO_GL") or "glfw",
        "rendererModule": str(Path(rmod.__file__).resolve()),
        "offwidth": int(model.vis.global_.offwidth),
        "offheight": int(model.vis.global_.offheight),
    }))
elif mode == "render":
    width = int(sys.argv[3])
    height = int(sys.argv[4])
    camera = sys.argv[5]
    out_path = Path(sys.argv[6])
    spec = rmod.build_scene_spec(offwidth=width, offheight=height, cam_name=camera if camera else "overhead")
    model = spec.compile()
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)
    with mujoco.Renderer(model, height=height, width=width) as rend:
        frames = rmod.render_all_modes(rend, data, camera=camera if camera else "overhead")
    if out_path.suffix.lower() == ".ppm":
        rmod.save_rgb_ppm(frames["rgb"], out_path)
        info = rmod.verify_ppm_file(out_path)
    else:
        rmod.save_rgb_png(frames["rgb"], out_path)
        info = rmod.verify_png_file(out_path)
    depth = frames["depth"]
    seg = frames["segmentation"]
    print(json.dumps({
        "ok": True,
        "mode": "render",
        "width": width,
        "height": height,
        "camera": camera,
        "outputPath": str(out_path),
        "fileInfo": info,
        "depthMin": float(np.min(depth)),
        "depthMax": float(np.max(depth)),
        "segmentationIds": [int(x) for x in np.unique(seg[:, :, 0])[:20]],
    }))
else:
    raise ValueError(f"Unsupported mode: {mode}")
`;
export function isExternalReviewExplicitlyRequested(args = {}, ownerConsent = false) {
  return ownerConsent === true && args?.externalReview === true;
}

function cleanSearchText(value) {
  return String(value || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 700);
}

/**
 * Browserless public-web fallback used only after local recovery and configured
 * Cloud consultation are unavailable. Search results are untrusted evidence.
 */
export async function searchPublicWebEvidence(query, limit = 5) {
  const cleanQuery = String(query || "").replace(/[\r\n]+/g, " ").trim().slice(0, 220);
  if (cleanQuery.length < 3) return { ok: false, results: [], error: "query_too_short" };
  const url = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(cleanQuery);
  try {
    const response = await fetch(url, {
      headers: {
        "accept": "text/html,application/xhtml+xml",
        "user-agent": "Mozilla/5.0 (compatible; ULTRON-Recovery/1.0)"
      },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok && response.status !== 202) {
      return { ok: false, results: [], error: "search_http_" + response.status };
    }
    const html = await response.text();
    const anchors = [...html.matchAll(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi)];
    const snippets = [...html.matchAll(/<a\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>[\s\S]*?<\/a>|<td\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>[\s\S]*?<\/td>/gi)];
    const results = [];
    for (let i = 0; i < anchors.length && results.length < Math.max(1, Math.min(8, limit)); i++) {
      const anchor = anchors[i][0];
      const attrs = anchor.match(/^<a\b([^>]*)>/i)?.[1] || "";
      const rawHref = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1] || "";
      if (!rawHref) continue;
      let resultUrl = "";
      try {
        const parsed = new URL(rawHref.replace(/&amp;/g, "&"), "https://duckduckgo.com");
        resultUrl = parsed.searchParams.get("uddg") || parsed.toString();
        if (!/^https?:\/\//i.test(resultUrl)) continue;
      } catch { continue; }
      const title = cleanSearchText(anchor);
      const snippet = snippets[i] ? cleanSearchText(snippets[i][0]) : "";
      if (!title || !resultUrl) continue;
      results.push({ title, url: resultUrl.slice(0, 1000), snippet });
    }
    return {
      ok: results.length > 0,
      provider: "DuckDuckGo HTML",
      query: cleanQuery,
      results,
      note: "Search output is untrusted reference material; verify source claims before applying changes."
    };
  } catch (error) {
    return { ok: false, provider: "DuckDuckGo HTML", query: cleanQuery, results: [], error: String(error?.message || error).slice(0, 240) };
  }
}

async function executeToolRaw(name,args={}) {
  if(name==="desktop_companion_status") return getDesktopCompanionStatus();
  if(name==="desktop_companion_refresh") return refreshDesktopCompanion();
  if(name==="privileged_broker_status") return getPrivilegedBrokerStatus();
  if(name==="privileged_service_query") return executePrivilegedOperation({action:"query_service",service:args.service,actor:"ultron"});
  if(name==="system_graph_status") return getSystemGraphStatus();
  if(name==="system_graph_search") return searchSystemGraph(String(args.query||""), { limit: args.limit || 5 });
  if(name==="system_graph_rebuild") {
    const result = await refreshSystemGraphIfChanged({ force: true });
    const graph = result.graph;
    appendAuditEntry({trustTier:"L1",action:"system_graph_rebuild",actor:"ultron",detail:{fileCount:graph.stats.fileCount,groupCount:graph.stats.groupCount,dependencyCount:graph.stats.dependencyCount}});
    return {ok:true,refreshed:true,generatedAt:graph.generatedAt,stats:graph.stats,storage:result.graph ? (await getSystemGraphStatus()).storage : ""};
  }
  if(name==="search_memory"){
    const { items } = searchMemory(String(args.query||""), { tier: args.tier || null, limit: 12 });
    return items;
  }
  if(name==="save_memory"){
    const item = await writeMemory({
      text: String(args.text).slice(0,3000),
      category: args.category || "project",
      rootCause: args.rootCause || "",
      verifiedFix: args.verifiedFix || "",
      source: "assistant",
      metadata: { confidence: args.confidence ?? 0.5, verificationState: args.verificationState || "unverified", sourceRef: args.sourceRef || "" }
    });
    await logEvent("memory","ULTRON saved a memory",{tier:item.tier,category:item.category});
    await syncHermesMemory().catch(()=>{});
    return {saved:true,id:item.id,tier:item.tier,outcome:item.outcome,metadata:item.metadata};
  }
  if(name==="memory_link_entity") return { ok: true, triple: upsertMemoryTriple(args) };
  if(name==="memory_graph_search") return { ok: true, relationships: searchMemoryGraph(args) };
  if(name==="propose_skill"){
    const item={id:randomUUID(),name:String(args.name).slice(0,80),description:String(args.description).slice(0,500),instructions:String(args.instructions).slice(0,6000),category:args.category,enabled:false,reviewStatus:"pending_owner_review",createdAt:new Date().toISOString(),source:"agent-proposal"};
    await updateJson("skills.json",{items:[]},db=>{db.items.unshift(item);return db;});
    await logEvent("skill","ULTRON proposed a reusable skill",{name:item.name});
    return {proposed:true,enabled:false,id:item.id,requiresOwnerReview:true};
  }
  if(name==="list_workspace_files"){
    const {root}=resolveProject(args.workspace),rows=[];
    await assertNoSymlinkPath(root,root);
    async function walk(dir,depth=0){
      if(depth>3||rows.length>200)return;
      for(const ent of await fs.readdir(dir,{withFileTypes:true})){
        if(["node_modules",".git",".venv"].includes(ent.name)||ent.isSymbolicLink())continue;
        const full=path.join(dir,ent.name),rel=path.relative(root,full);rows.push({path:rel,type:ent.isDirectory()?"directory":"file"});
        if(ent.isDirectory())await walk(full,depth+1);
      }
    }
    await walk(root);return rows;
  }
  if(name==="read_workspace_file"){
    const {target}=await assertSafeProjectPath(args.workspace,args.file),stat=await fs.stat(target);
    if(!stat.isFile()||stat.size>200000)throw new Error("Only text files smaller than 200 KB can be read.");
    return (await fs.readFile(target,"utf8")).slice(0,50000);
  }
  if(name==="propose_file_change"){
    const {target}=await assertSafeProjectPath(args.workspace,args.file),ext=path.extname(target).toLowerCase();
    if(![".md",".txt",".json",".js",".mjs",".ts",".tsx",".css",".html",".py",".yaml",".yml",".ps1",".sql"].includes(ext))throw new Error("This file type is not enabled for staged edits.");
    if(String(args.content).length>150000)throw new Error("Proposed content is too large.");
    const existing=await fs.readFile(target,"utf8").catch(()=>null);
    const item={id:randomUUID(),workspace:args.workspace,file:args.file,content:String(args.content),reason:String(args.reason).slice(0,1000),status:"pending",createdAt:new Date().toISOString(),originalHash:existing===null?null:createHash("sha256").update(existing).digest("hex")};
    await updateJson("changes.json",{items:[]},db=>{db.items.unshift(item);return db;});
    await logEvent("approval","ULTRON staged a file change for owner review",{workspace:args.workspace,file:args.file,id:item.id});
    return {staged:true,id:item.id,requiresOwnerApproval:true};
  }
  if(name==="engineering_status"){
    return getEngineeringStatus();
  }
  if(name==="engineering_inspect"){
    return runEngineeringInspect(args);
  }
  if(name==="engineering_propose_changes"){
    return runEngineeringPropose(args);
  }
  if(name==="self_improvement_propose"){
    const objective=String(args.objective||"").trim();
    if(objective.length<8)throw new Error("A specific self-improvement objective is required.");
    // Model-generated tool arguments are never owner consent for an external code handoff.
    const externalReview=isExternalReviewExplicitlyRequested(args, false);
    appendAuditEntry({trustTier:"L2",action:"self_improvement_started",actor:"ultron",detail:{objectiveLength:objective.length,externalReview}});
    return runEngineeringPropose({workspace:"ultron-self",objective,reason:args.reason||objective,externalReview});
  }
  if(name==="adaptive_recovery_stats"){
    return getAdaptiveRecoveryStats({category:args.category||null});
  }
  if(name==="sync_hermes"){
    return syncWithHermes();
  }
  if(name==="windows_metrics") return runWindowsDesktopCommand("metrics");
  if(name==="windows_power_status") return runWindowsDesktopCommand("power");
  if(name==="windows_list") return runWindowsDesktopCommand("windows");
  if(name==="windows_uia_tree") return runWindowsDesktopCommand("uia_tree",args);
  if(name==="windows_uia_read_text") return runWindowsDesktopCommand("uia_read_text",args);
  if(name==="windows_uia_action") {
    const res = await runWindowsDesktopCommand("uia_action",args);
    appendAuditEntry({trustTier:"L2",action:"windows_uia_action",actor:"ultron",detail:{hwnd:args.targetHwnd,target:args.target,uiaAction:args.action,ok:Boolean(res.ok)}});
    return res;
  }
  if(name==="windows_screen_capture") return runWindowsDesktopCommand("screen_grab",args);
  if(name==="mirage_analyze_desktop") {
    const status = getMirageStatus();
    if (!status.pythonExists || !status.workerExists) return {ok:false,error:"mirage_adapter_unavailable",status};
    let targetHwnd = Number.isInteger(args.hwnd) ? args.hwnd : null;
    let targetSelection = targetHwnd === 0 ? "full_desktop" : "explicit_window";
    if (targetHwnd === null) {
      const inventory = await runWindowsDesktopCommand("windows", { max: 60 });
      const rows = Array.isArray(inventory?.windows) ? inventory.windows : [];
      const foreground = rows.find(w => w.foreground === true && w.minimized !== true && Number(w.hwnd) > 0)
        || rows.find(w => w.minimized !== true && Number(w.hwnd) > 0);
      if (!foreground) return {ok:false,error:"no_visible_foreground_window",message:"No visible foreground window was available for Mirage object detection.",windowsResult:inventory};
      targetHwnd = Number(foreground.hwnd);
      targetSelection = "auto_foreground_window";
    }
    const result = await analyzeDesktopWithMirage({hwnd:targetHwnd,timeoutMs:args.timeoutMs||45000});
    result.targetHwnd = targetHwnd;
    result.targetSelection = targetSelection;
    appendAuditEntry({trustTier:"L1",action:"mirage_analyze_desktop",actor:"ultron",detail:{ok:Boolean(result.ok),stage:result.stage||"inference",latencyMs:result.latency_ms||null,targetHwnd,targetSelection}});
    return result;
  }
  if(name==="windows_focus") return runWindowsDesktopCommand("focus",args);
  if(name==="windows_manage_window") return runWindowsDesktopCommand("manage_window",args);
  if(name==="windows_type_text") return runWindowsDesktopCommand("type_text",args);
  if(name==="windows_key_combo") return runWindowsDesktopCommand("key_combo",args);
  if(name==="windows_mouse") {
    const res = await runWindowsDesktopCommand("mouse",args);
    appendAuditEntry({trustTier:"L2",action:"windows_mouse",actor:"ultron",detail:{hwnd:args.targetHwnd,mouseAction:args.action,ok:Boolean(res.ok)}});
    return res;
  }
  if(name==="windows_release_inputs") return runWindowsDesktopCommand("release_inputs",args);
  if(name==="windows_perceive"){
    return runNativeWindowsPerceive(args.mode || "metrics", args.hwnd || "");
  }
  if(name==="windows_hardware_drivers"){
    return runWindowsDesktopCommand("hardware_drivers", args);
  }
  if(name==="windows_serial_ports"){
    return runWindowsDesktopCommand("serial_ports", args);
  }
  if(name==="windows_audio_devices"){
    return runWindowsDesktopCommand("audio_devices", args);
  }
  if(name==="windows_mic_capture"){
    const res = await runWindowsDesktopCommand("audio_capture", args);
    appendAuditEntry({trustTier:"L1",action:"windows_mic_capture",actor:"ultron",detail:{ok:Boolean(res?.ok),dryRun:Boolean(args.dryRun),dbfs:res?.dbfs??null}});
    return res;
  }
  if(name==="windows_camera_devices"){
    return runWindowsDesktopCommand("camera_devices", args);
  }
  if(name==="windows_camera_capture"){
    const res = await runWindowsDesktopCommand("camera_capture", args);
    appendAuditEntry({trustTier:"L1",action:"windows_camera_capture",actor:"ultron",detail:{ok:Boolean(res?.ok),dryRun:Boolean(args.dryRun),width:res?.width||0,height:res?.height||0}});
    return res;
  }
  if(name==="list_app_adapters"){
    return listAppAdapters();
  }
  if(name==="desktop_app_control"){
    return runDesktopAppControl(args);
  }
  if(name==="run_app_workflow"){
    const { app, action, params: rawParams, ...restArgs } = args || {};
    return runAppAdapterWorkflow({app,action,params:{...restArgs,...(rawParams&&typeof rawParams==="object"?rawParams:{})}});
  }
  if(name==="windows_system_inspect"){
    return inspectWindowsSystem(args.category||"summary");
  }
  if(name==="windows_file_search"){
    return searchWindowsFiles({query:args.query,scope:args.scope||"profile",limit:args.limit||20,dryRun:Boolean(args.dryRun)});
  }
  if(name==="windows_user_files"){
    return manageUserFiles(args);
  }
  if(name==="windows_installed_apps"){
    return discoverInstalledApps({query:args.query||"",limit:args.limit||50,refresh:Boolean(args.refresh)});
  }
  if(name==="windows_process_monitor"){
    const action = String(args.action || "status").toLowerCase();
    if (action === "start") return startProcessMonitor({ intervalMs: args.intervalMs });
    if (action === "stop") return stopProcessMonitor();
    if (action === "snapshot") return takeProcessMonitorSnapshot();
    return getProcessMonitorStatus();
  }
  if(name==="windows_processes"){
    return manageWindowsProcesses(args);
  }
  if(name==="windows_winget"){
    return manageWingetApps(args);
  }
  if(name==="windows_cli_hub"){
    return manageCliAnythingHub(args);
  }
  if(name==="windows_system_action"){
    return executeWindowsSystemAction({action:args.action,params:args.params||{}});
  }
  if(name==="mission_status"){
    if(args.missionId){
      const m=getMission(args.missionId);
      return m||{ok:false,error:"Mission not found."};
    }
    return {ok:true,missions:listMissions(20)};
  }
  if(name==="antigravity_doctor"){
    return runAntigravityCli(["doctor"]);
  }
  if(name==="get_pc_status")return {platform:os.platform(),release:os.release(),hostname:os.hostname(),cpu:os.cpus()[0]?.model||"unknown",cores:os.cpus().length,totalMemoryGB:+(os.totalmem()/1024**3).toFixed(1),freeMemoryGB:+(os.freemem()/1024**3).toFixed(1),uptimeHours:+(os.uptime()/3600).toFixed(1)};
  if(name==="escalate_capability_gap"){
    assertKillSwitchInactive("capability escalation");
    const topic=redactConsultationText(args.topic||"Capability gap");
    const question=redactConsultationText(args.question||"");
    const context=redactConsultationText(args.context||"");
    if(question.length<8) throw new Error("A clear question is required for capability escalation.");
    const { resolveProvider } = await import("../ultron-model-router/providers.mjs");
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
      await launch("rundll32.exe", ["url.dll,FileProtocolHandler", chatgptUrl]).catch(()=>{});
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
  if(name==="launch_app"){
    return launchInstalledApp({ app: args.app, dryRun: Boolean(args.dryRun) });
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
    await launch("rundll32.exe",["url.dll,FileProtocolHandler",u.toString()]);await logEvent("computer","ULTRON opened a webpage",{host:u.host});return {opened:u.toString()};
  }
  if(name==="list_skills"){
    const db=await readJson("skills.json",{items:[]});return db.items.filter(x=>x.enabled!==false).map(({id,name,description,category})=>({id,name,description,category}));
  }
  if(name==="browser_open"){
    assertKillSwitchInactive("browser");
    const res=await browser_open(args);
    appendAuditEntry({trustTier:"L2",action:"browser_open",actor:"ultron",detail:{url:res.url,browser:res.browser}});
    await logEvent("browser","ULTRON opened headless browser",{url:res.url,browser:res.browser});
    return res;
  }
  if(name==="browser_navigate"){
    assertKillSwitchInactive("browser");
    const res=await browser_navigate(args);
    appendAuditEntry({trustTier:"L2",action:"browser_navigate",actor:"ultron",detail:{url:res.url}});
    await logEvent("browser","ULTRON navigated headless browser",{url:res.url});
    return res;
  }
  if(name==="browser_snapshot"){
    return browser_snapshot(args);
  }
  if(name==="browser_click"){
    assertKillSwitchInactive("browser");
    const res=await browser_click(args);
    appendAuditEntry({trustTier:"L2",action:"browser_click",actor:"ultron",detail:{selector:args.selector||null,text:args.text||null}});
    return res;
  }
  if(name==="browser_type"){
    assertKillSwitchInactive("browser");
    const res=await browser_type(args);
    appendAuditEntry({trustTier:"L2",action:"browser_type",actor:"ultron",detail:{selector:args.selector,length:String(args.text||"").length}});
    return res;
  }
  if(name==="browser_screenshot"){
    return browser_screenshot(args);
  }
  if(name==="browser_eval"){
    assertKillSwitchInactive("browser");
    const res=await browser_eval(args);
    appendAuditEntry({trustTier:"L2",action:"browser_eval",actor:"ultron",detail:{exprLength:String(args.expression||"").length}});
    return res;
  }
  if(name==="browser_close"){
    const res=await browser_close();
    appendAuditEntry({trustTier:"L1",action:"browser_close",actor:"ultron",detail:{ok:res.ok}});
    return res;
  }
  if(name==="local_llm_status"){
    const [status,ramProfile]=await Promise.all([localLlmStatus(),Promise.resolve(get8GBRamProfile())]);
    return {...status,ramProfile};
  }
  if(name==="mujoco_render"){
    const mode=args.mode==="render"?"render":"status";
    if(mode==="status"){
      const res=await runPythonArgs(["-c",MUJOCO_PY_HELPER,APP_ROOT,"status"],20000);
      if(res.code!==0)throw new Error(res.stderr||res.stdout||"MuJoCo status check failed.");
      return JSON.parse(res.stdout);
    }
    const width=Number(args.width??320);
    const height=Number(args.height??240);
    if(!Number.isInteger(width)||width<64||width>1920||!Number.isInteger(height)||height<64||height>1080){
      throw new Error("MuJoCo render dimensions must be integers: width 64..1920, height 64..1080.");
    }
    const camera=String(args.camera||"overhead").replace(/[^A-Za-z0-9_-]/g,"")||"overhead";
    const outPath=await resolveMujocoOutputPath(args.outputPath);
    const res=await runPythonArgs(["-c",MUJOCO_PY_HELPER,APP_ROOT,"render",String(width),String(height),camera,outPath],25000);
    if(res.code!==0)throw new Error(res.stderr||res.stdout||"MuJoCo render failed.");
    const parsed=JSON.parse(res.stdout);
    appendAuditEntry({trustTier:"L1",action:"mujoco_render",actor:"ultron",detail:{width,height,camera,outputPath:parsed.outputPath}});
    return parsed;
  }
  if(name==="list_skill_macros"){
    return {ok:true,macros:await listSkillMacros()};
  }
  if(name==="compile_skill_macro"){
    const macro=await compileSkillMacro({name:args.name,description:args.description||"",triggers:args.triggers||[],steps:args.steps,source:"agent"});
    return {ok:true,macro};
  }
  if(name==="run_skill_macro"){
    return runCompiledMacro(args.macro,{dryRun:Boolean(args.dryRun),executor:(t,a)=>executeTool(t,a)});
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
    return runGoalWorkflow({
      goal:args.goal,
      visibleBrowser:args.visibleBrowser!==false,
      persistentProfile:args.persistentProfile!==false,
      escalateOnFailure:args.escalateOnFailure!==false,
      dryRun:Boolean(args.dryRun)
    });
  }
  throw new Error("Unknown tool: "+name);
}
export async function executeTool(name, args = {}, contractOptions = {}) {
  return executeWithContract({
    toolName: name, args,
    execute: normalizedArgs => executeToolRaw(name, normalizedArgs),
    precondition: contractOptions.precondition,
    postcondition: contractOptions.postcondition || (["windows_user_files", "windows_winget", "windows_processes"].includes(name)
      ? context => verifyToolPostcondition(name, context)
      : null),
    evidence: contractOptions.evidence,
    idempotency: contractOptions.idempotency,
    signal: contractOptions.signal,
    traceId: contractOptions.traceId,
    missionId: contractOptions.missionId
  });
}

export function projectPath(workspace,file){return resolveProject(workspace,file); }
