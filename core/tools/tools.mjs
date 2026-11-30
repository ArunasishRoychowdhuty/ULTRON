import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readJson, updateJson, APP_ROOT, DATA_ROOT, WORKSPACE_ROOT, logEvent } from "../memory/store.mjs";
import { addMemoryRecord, searchMemoryFTS, appendAuditEntry } from "../memory/memory-db.mjs";
import { getSystemGraphStatus, searchSystemGraph, refreshSystemGraphIfChanged } from "../knowledge/system-graph.mjs";
import { syncWithHermes, syncHermesMemory } from "../memory/hermes-sync.mjs";
import { getEngineeringStatus, runEngineeringInspect, runEngineeringPropose } from "../../engines/code-engine/bridge.mjs";
import { runNativeWindowsPerceive, runWindowsDesktopCommand, runAntigravityCli, AGY_PYTHON_EXE } from "./native-and-agy.mjs";
import { listAppAdapters, runAppAdapterWorkflow } from "../apps/adapters.mjs";
import { SYSTEM_CATEGORIES, inspectWindowsSystem, executeWindowsSystemAction } from "../system/windows-manager.mjs";
import { getMission, listMissions } from "../missions/mission-supervisor.mjs";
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
import { localLlmStatus, get8GBRamProfile } from "../../engines/local-llm/index.mjs";
import { analyzeDesktopWithMirage, getMirageStatus } from "../desktop/mirage-client.mjs";
import { getDesktopCompanionStatus, refreshDesktopCompanion } from "../desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../system/privileged-broker.mjs";
import { executePrivilegedOperation } from "../system/privileged-operations.mjs";
import { getAdaptiveRecoveryStats } from "../orchestrator/adaptive-recovery.mjs";
import { compileSkillMacro, listSkillMacros, runCompiledMacro } from "../skills/macro-compiler.mjs";

export const toolDefinitions = [
  { type:"function", function:{ name:"system_graph_status", description:"Inspect the persistent ULTRON System Brain Graph, indexing freshness, subsystem counts and architecture artifact paths.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"system_graph_search", description:"Search linked ULTRON subsystem notes and retrieve relevant source files, entry points, capabilities and dependencies for a task. Notes are structural hints; verify live state before acting.", parameters:{type:"object",properties:{query:{type:"string",minLength:2,maxLength:500},limit:{type:"integer",minimum:1,maximum:12}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"system_graph_rebuild", description:"Refresh ULTRON's persistent source architecture graph and linked subsystem notes. Scans only allowlisted source/document files and excludes secrets, runtime state and large binaries.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_companion_status", description:"Inspect whether ULTRON's user-session Desktop Companion is running, which native bridge is available, and when its last safe telemetry heartbeat succeeded.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"desktop_companion_refresh", description:"Refresh read-only Desktop Companion telemetry for the current interactive Windows session. This does not capture screenshots or perform input actions.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_broker_status", description:"Check whether the separate ACL-protected ULTRON Privileged OS Broker service is installed, connected and reporting its allowlisted capabilities. Read-only.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"privileged_service_query", description:"Query the live state of an allowlisted Windows service through the LocalSystem Broker. Read-only; services are restricted to Spooler, BITS, W32Time, Dnscache, EventLog, MpsSvc and WinDefend.", parameters:{type:"object",properties:{service:{type:"string",enum:["Spooler","BITS","W32Time","Dnscache","EventLog","MpsSvc","WinDefend"]}},required:["service"],additionalProperties:false} } },
  { type:"function", function:{ name:"search_memory", description:"Search the user's 5-tier ULTRON memory (personal, episodic, semantic, procedural, failure) via FTS5 full-text index.", parameters:{type:"object",properties:{query:{type:"string"},tier:{type:"string",enum:["personal","episodic","semantic","procedural","failure"]}},required:["query"],additionalProperties:false} } },
  { type:"function", function:{ name:"save_memory", description:"Save a concise useful fact, pattern, or failure lesson to ULTRON's 5-tier memory (synced with SQLite FTS5 & Hermes).", parameters:{type:"object",properties:{text:{type:"string"},category:{type:"string",enum:["personal","project","preference","procedure","episodic","semantic","procedural","failure"]},rootCause:{type:"string"},verifiedFix:{type:"string"}},required:["text","category"],additionalProperties:false} } },
  { type:"function", function:{ name:"propose_skill", description:"Propose a reusable skill based on a successful repeatable workflow. The skill is created disabled and must be enabled by the owner.", parameters:{type:"object",properties:{name:{type:"string"},description:{type:"string"},instructions:{type:"string"},category:{type:"string",enum:["coding","research","system","custom"]}},required:["name","description","instructions","category"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_workspace_files", description:"List files in an approved ULTRON project workspace.", parameters:{type:"object",properties:{workspace:{type:"string"}},required:["workspace"],additionalProperties:false} } },
  { type:"function", function:{ name:"read_workspace_file", description:"Read a text file from an approved project workspace.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"}},required:["workspace","file"],additionalProperties:false} } },
  { type:"function", function:{ name:"propose_file_change", description:"Stage a proposed code/file change for owner review. It does not modify the project until the owner approves it in the ULTRON dashboard.", parameters:{type:"object",properties:{workspace:{type:"string"},file:{type:"string"},content:{type:"string"},reason:{type:"string"}},required:["workspace","file","content","reason"],additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_status", description:"Check whether the local Prime Agent code engine CLI is installed and report its version.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_inspect", description:"Run Prime Agent code engine read-only inspection on a disposable copy of an approved workspace.", parameters:{type:"object",properties:{workspace:{type:"string"},objective:{type:"string"},maxRuntimeSeconds:{type:"integer"}},required:["workspace","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"engineering_propose_changes", description:"Run Prime Agent code engine on a disposable sandbox copy of a workspace and automatically stage all changed files into ULTRON Control Center Pending Approvals queue.", parameters:{type:"object",properties:{workspace:{type:"string"},objective:{type:"string"},reason:{type:"string"},maxRuntimeSeconds:{type:"integer"}},required:["workspace","objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"self_improvement_propose", description:"Let ULTRON propose changes to its own source code. Prime Agent edits only a disposable sandbox copy; a separate read-only review pass returns PASS or CHANGES_REQUIRED, allowing one repair and re-review cycle. Syntax and trusted tests run before sanitized diffs are staged into Pending Approvals and opened in Notepad. Original files remain untouched until owner approval. externalReview is strictly opt-in: open ChatGPT with a sanitized handoff packet only when the owner explicitly sets externalReview=true; default is false, with no silent upload or automatic reading of ChatGPT replies.", parameters:{type:"object",properties:{objective:{type:"string",minLength:8,maxLength:2000},reason:{type:"string",maxLength:1000},externalReview:{type:"boolean"}},required:["objective"],additionalProperties:false} } },
  { type:"function", function:{ name:"adaptive_recovery_stats", description:"Read ULTRON's persistent per-method recovery success rates, attempt counts and recent failures.", parameters:{type:"object",properties:{category:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"sync_hermes", description:"Synchronize ULTRON memory and skills bidirectionally with the local Hermes runtime.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_metrics", description:"Read Windows desktop metrics and the current foreground window through ULTRON's native C++20 agent.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_power_status", description:"Read AC, battery, charging and battery-saver telemetry through the native Windows agent.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_list", description:"List visible top-level Windows windows with HWND, process path, title and bounds. Use this before any targeted desktop input.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_uia_tree", description:"Inspect a bounded UI Automation tree for a window. This is read-only; use it to understand controls before proposing an action.", parameters:{type:"object",properties:{hwnd:{type:"integer"},maxDepth:{type:"integer",minimum:1,maximum:4},maxNodes:{type:"integer",minimum:1,maximum:120}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_uia_read_text", description:"Read visible non-password text or control value from a window via UI Automation TextPattern/ValuePattern.", parameters:{type:"object",properties:{hwnd:{type:"integer"},target:{type:"string"},maxChars:{type:"integer",minimum:1,maximum:20000}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_uia_action", description:"Interact semantically with a visible window UI element via UIA patterns (invoke, toggle, select, expand, collapse, set_text) without needing mouse clicks.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},target:{type:"string"},action:{type:"string",enum:["auto","invoke","toggle","select","expand","collapse","set_text"]},value:{type:"string",maxLength:2000},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","target","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_screen_capture", description:"Capture the current desktop or a specific window (when hwnd is set) to a local BMP under ULTRON's private data directory and verify rendered pixel content.", parameters:{type:"object",properties:{hwnd:{type:"integer"}},additionalProperties:false} } },
  { type:"function", function:{ name:"mirage_analyze_desktop", description:"Analyze a local desktop screenshot or foreground window with the optional Cactus Mirage vision model. Returns visual observations only; never performs UI actions or grants permission.", parameters:{type:"object",properties:{sections:{type:"string",enum:["objects,text","objects","text"]},hwnd:{type:"integer"},timeoutMs:{type:"integer",minimum:5000,maximum:90000}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_focus", description:"Focus a visible window by HWND or title. This is a normal user-session action and is blocked by ULTRON's emergency kill-switch.", parameters:{type:"object",properties:{hwnd:{type:"integer"},title:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_manage_window", description:"Minimize, maximize, restore or move/resize a visible user window by HWND. Closing windows is intentionally not exposed for unattended execution.", parameters:{type:"object",properties:{hwnd:{type:"integer"},action:{type:"string",enum:["minimize","maximize","restore","move_resize"]},x:{type:"integer"},y:{type:"integer"},width:{type:"integer"},height:{type:"integer"},purpose:{type:"string",minLength:8,maxLength:300}},required:["hwnd","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_type_text", description:"Type ordinary non-sensitive text into a verified foreground application window. First call windows_list and use its HWND; shell/terminal, registry editor, Task Manager and installer targets are blocked. Never use this for passwords, payments, messages, external submissions, or privileged commands.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},text:{type:"string",maxLength:1200},purpose:{type:"string",minLength:8,maxLength:300}},required:["targetHwnd","text","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_key_combo", description:"Send an allowlisted non-destructive navigation/editing shortcut to the verified foreground window. Allowed combinations are CTRL+A/C/S/Z/Y/F/L/N, ALT+TAB, TAB, ESC, arrows, HOME, END, PAGEUP, PAGEDOWN and F5. Do not use for submitting forms or privileged/security operations.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},combo:{type:"string"},purpose:{type:"string",minLength:8,maxLength:300}},required:["targetHwnd","combo","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_mouse", description:"Perform bounded mouse move, click, double_click, right_click, scroll_up or scroll_down strictly inside a verified foreground window's bounds.", parameters:{type:"object",properties:{targetHwnd:{type:"integer"},x:{type:"integer"},y:{type:"integer"},action:{type:"string",enum:["move","click","left_click","double_click","right_click","scroll_up","scroll_down"]},purpose:{type:"string",minLength:8,maxLength:300},dryRun:{type:"boolean"}},required:["targetHwnd","x","y","action","purpose"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_perceive", description:"Read basic native Windows perception modes through the C++20 engine. Clipboard access is deliberately blocked for privacy.", parameters:{type:"object",properties:{mode:{type:"string",enum:["metrics","power","windows","uia-tree","uia-read-text"]},hwnd:{type:"integer"}},required:["mode"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_app_adapters", description:"List ULTRON application adapters (Notepad, Explorer, Edge, Windows Settings, VS Code) and their verification capabilities.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"run_app_workflow", description:"Execute a typed, postcondition-verified application workflow for Notepad, Explorer, Edge, or Windows Settings.", parameters:{type:"object",properties:{app:{type:"string",enum:["notepad","explorer","edge","settings"]},action:{type:"string"},params:{type:"object"}},required:["app","action"],additionalProperties:false} } },
  { type:"function", function:{ name:"windows_system_inspect", description:"Inspect typed Windows 11 system inventory (display, audio, network, bluetooth, power, storage, applications, startup, services, security, updates, devices, peripherals, session_health).", parameters:{type:"object",properties:{category:{type:"string",enum:["summary",...SYSTEM_CATEGORIES]}},additionalProperties:false} } },
  { type:"function", function:{ name:"windows_system_action", description:"Execute a typed, allowlisted Windows user-session system or voice operation (audio_volume, set_power_scheme, restore_power_scheme, network_dns_probe, storage_temp_preview, open_settings_page, voice_speak, voice_listen_once, launch_voice_access).", parameters:{type:"object",properties:{action:{type:"string",enum:["audio_volume","set_power_scheme","restore_power_scheme","network_dns_probe","storage_temp_preview","open_settings_page","voice_speak","voice_listen_once","launch_voice_access"]},params:{type:"object"}},required:["action"],additionalProperties:false} } },
  { type:"function", function:{ name:"mission_status", description:"Inspect persistent Task DAG missions, checkpoints, and crash-recovery reconciliation status.", parameters:{type:"object",properties:{missionId:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"antigravity_doctor", description:"Inspect the Google Antigravity SDK 8-member council, safety policies, audit chain, and provider readiness.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"get_pc_status", description:"Read basic PC health information such as operating system, RAM, CPU and uptime.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"launch_app", description:"Open one application from the approved allowlist: notepad, calculator, explorer, edge, chrome or vscode.", parameters:{type:"object",properties:{app:{type:"string",enum:["notepad","calculator","explorer","edge","chrome","vscode"]}},required:["app"],additionalProperties:false} } },
  { type:"function", function:{ name:"open_url", description:"Open a user-requested HTTP or HTTPS webpage in the default browser.", parameters:{type:"object",properties:{url:{type:"string"}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"list_skills", description:"List enabled ULTRON skills and their descriptions.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_open", description:"Open a headless CDP browser session (Edge/Chrome) with strict HTTP/HTTPS URL validation.", parameters:{type:"object",properties:{url:{type:"string"},timeoutMs:{type:"integer",minimum:1000,maximum:60000}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_navigate", description:"Navigate the active headless browser session to an HTTP/HTTPS URL.", parameters:{type:"object",properties:{url:{type:"string"},timeoutMs:{type:"integer",minimum:1000,maximum:60000}},required:["url"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_snapshot", description:"Extract a structured snapshot of text, links, and form fields from the active browser page.", parameters:{type:"object",properties:{maxTextLength:{type:"integer",minimum:10,maximum:100000},maxLinks:{type:"integer",minimum:1,maximum:500},maxFields:{type:"integer",minimum:1,maximum:200}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_click", description:"Click an element in the active browser page by CSS selector, visible text, or coordinates.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},x:{type:"number"},y:{type:"number"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_type", description:"Type text into an input or textarea element matched by CSS selector in the active browser page.", parameters:{type:"object",properties:{selector:{type:"string"},text:{type:"string"},clear:{type:"boolean"}},required:["selector","text"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_screenshot", description:"Capture a screenshot (PNG/JPEG/WEBP) of the active browser page.", parameters:{type:"object",properties:{format:{type:"string",enum:["png","jpeg","webp"]},quality:{type:"integer",minimum:1,maximum:100},fullPage:{type:"boolean"}},additionalProperties:false} } },
  { type:"function", function:{ name:"browser_eval", description:"Evaluate a JavaScript expression in the active browser page context.", parameters:{type:"object",properties:{expression:{type:"string"}},required:["expression"],additionalProperties:false} } },
  { type:"function", function:{ name:"browser_close", description:"Close the active headless browser session and clean up temporary browser state.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"local_llm_status", description:"Inspect local OpenAI-compatible LLM servers (Ollama, llama.cpp), installed GGUF models, and 8 GB RAM profile.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"mujoco_render", description:"Check MuJoCo headless renderer readiness or render RGB/depth/segmentation frames via engines/mujoco-engine/renderer.py.", parameters:{type:"object",properties:{mode:{type:"string",enum:["status","render"]},width:{type:"integer",minimum:64,maximum:1920},height:{type:"integer",minimum:64,maximum:1080},camera:{type:"string"},outputPath:{type:"string"}},additionalProperties:false} } },
  { type:"function", function:{ name:"list_skill_macros", description:"List compiled deterministic zero-LLM skill macros and their latency stats.", parameters:{type:"object",properties:{},additionalProperties:false} } },
  { type:"function", function:{ name:"compile_skill_macro", description:"Compile a verified repeatable sequence of safe desktop/system tools into a zero-LLM deterministic macro.", parameters:{type:"object",properties:{name:{type:"string"},description:{type:"string"},triggers:{type:"array",items:{type:"string"}},steps:{type:"array",items:{type:"object"}}},required:["name","steps"],additionalProperties:false} } },
  { type:"function", function:{ name:"run_skill_macro", description:"Execute a compiled deterministic skill macro with zero LLM inference calls.", parameters:{type:"object",properties:{macro:{type:"string"},dryRun:{type:"boolean"}},required:["macro"],additionalProperties:false} } }
];

function resolveProject(workspace,file="") {
  if(!workspace||path.isAbsolute(workspace)||/^[A-Za-z]:/.test(workspace)||workspace.split(/[\\/]/).some(x=>x==="..")) throw new Error("Workspace must be a relative folder under ULTRON/projects.");
  const root=path.resolve(WORKSPACE_ROOT,workspace), rel=path.relative(WORKSPACE_ROOT,root);
  if(rel===".."||rel.startsWith(".."+path.sep)||path.isAbsolute(rel)) throw new Error("Workspace escapes project root.");
  const target=file?path.resolve(root,file):root, f=path.relative(root,target);
  if(f===".."||f.startsWith(".."+path.sep)||path.isAbsolute(f)) throw new Error("File path escapes workspace.");
  return {root,target};
}
async function assertNoSymlinkPath(root,target) {
  const rootInfo=await fs.lstat(root);
  if(rootInfo.isSymbolicLink())throw new Error("Workspace root cannot be a symbolic link.");
  const relative=path.relative(root,target);
  if(relative===".."||relative.startsWith(".."+path.sep)||path.isAbsolute(relative))throw new Error("Target escapes workspace.");
  let current=root;
  for(const part of relative.split(path.sep).filter(Boolean)) {
    current=path.join(current,part);
    let info=null;
    try{info=await fs.lstat(current);}catch(err){if(err.code!=="ENOENT")throw err;}
    if(info?.isSymbolicLink())throw new Error("Symbolic links are not allowed in project workspaces.");
  }
}
export async function assertSafeProjectPath(workspace,file) {
  const resolved=resolveProject(workspace,file);
  await assertNoSymlinkPath(resolved.root,resolved.target);
  return resolved;
}

const SELF_EDITABLE_ROOTS = Object.freeze(["core", "apps/control-center", "engines", "tests"]);
const SELF_EDITABLE_EXTENSIONS = new Set([".md", ".txt", ".json", ".js", ".mjs", ".ts", ".tsx", ".css", ".html", ".py", ".yaml", ".yml", ".ps1", ".sql"]);

export async function assertSafeSelfEditPath(file) {
  const rel = String(file || "").replace(/\\/g, "/").trim();
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Self-edit path must be a clean relative source path.");
  }
  if (!SELF_EDITABLE_ROOTS.some(root => rel === root || rel.startsWith(root + "/"))) {
    throw new Error("Self-edit is restricted to core/, apps/control-center/, engines/ and tests/.");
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
function launch(exe,args=[]) {
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{detached:true,stdio:"ignore",windowsHide:true});
    child.on("error",reject);child.unref();resolve();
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
  const workspacesRoot = path.join(APP_ROOT, "workspaces");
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
sys.path.insert(0, str(root / "engines" / "mujoco-engine"))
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
export function isExternalReviewExplicitlyRequested(args = {}) {
  return args?.externalReview === true;
}

export async function executeTool(name,args={}) {
  if(name==="desktop_companion_status") return getDesktopCompanionStatus();
  if(name==="desktop_companion_refresh") return refreshDesktopCompanion();
  if(name==="privileged_broker_status") return getPrivilegedBrokerStatus();
  if(name==="privileged_service_query") return executePrivilegedOperation({action:"query_service",service:args.service});
  if(name==="system_graph_status") return getSystemGraphStatus();
  if(name==="system_graph_search") return searchSystemGraph(String(args.query||""), { limit: args.limit || 5 });
  if(name==="system_graph_rebuild") {
    const result = await refreshSystemGraphIfChanged({ force: true });
    const graph = result.graph;
    appendAuditEntry({trustTier:"L1",action:"system_graph_rebuild",actor:"ultron",detail:{fileCount:graph.stats.fileCount,groupCount:graph.stats.groupCount,dependencyCount:graph.stats.dependencyCount}});
    return {ok:true,refreshed:true,generatedAt:graph.generatedAt,stats:graph.stats,storage:result.graph ? (await getSystemGraphStatus()).storage : ""};
  }
  if(name==="search_memory"){
    const { items } = searchMemoryFTS(String(args.query||""), { tier: args.tier || null, limit: 12 });
    return items;
  }
  if(name==="save_memory"){
    const item = await addMemoryRecord({
      text: String(args.text).slice(0,3000),
      category: args.category || "project",
      rootCause: args.rootCause || "",
      verifiedFix: args.verifiedFix || "",
      source: "assistant"
    });
    await logEvent("memory","ULTRON saved a memory",{tier:item.tier,category:item.category});
    await syncHermesMemory().catch(()=>{});
    return {saved:true,id:item.id,tier:item.tier,outcome:item.outcome};
  }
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
    const externalReview=isExternalReviewExplicitlyRequested(args);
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
    const result = await analyzeDesktopWithMirage({sections:args.sections||"objects,text",hwnd:args.hwnd||0,timeoutMs:args.timeoutMs||45000});
    appendAuditEntry({trustTier:"L1",action:"mirage_analyze_desktop",actor:"ultron",detail:{ok:Boolean(result.ok),stage:result.stage||"inference",latencyMs:result.latency_ms||null}});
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
  if(name==="windows_perceive"){
    return runNativeWindowsPerceive(args.mode || "metrics", args.hwnd || "");
  }
  if(name==="list_app_adapters"){
    return listAppAdapters();
  }
  if(name==="run_app_workflow"){
    return runAppAdapterWorkflow({app:args.app,action:args.action,params:args.params||{}});
  }
  if(name==="windows_system_inspect"){
    return inspectWindowsSystem(args.category||"summary");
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
  if(name==="launch_app"){
    assertKillSwitchInactive("application launch");
    const apps={notepad:"notepad.exe",calculator:"calc.exe",explorer:"explorer.exe",edge:"msedge.exe",chrome:"chrome.exe",vscode:"code.exe"},exe=apps[args.app];
    if(!exe)throw new Error("Application is not allowlisted.");await launch(exe);await logEvent("computer","ULTRON launched an application",{app:args.app});return {launched:args.app};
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
  throw new Error("Unknown tool: "+name);
}
export function projectPath(workspace,file){return resolveProject(workspace,file);}
