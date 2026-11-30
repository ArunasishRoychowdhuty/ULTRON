import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WORKSPACE_ROOT, DATA_ROOT, logEvent } from "../memory/store.mjs";
import { appendAuditEntry } from "../memory/memory-db.mjs";
import { runWindowsDesktopCommand } from "../tools/native-and-agy.mjs";
import {
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_screenshot,
  browser_close,
  validateUrl
} from "../tools/browser-automation.mjs";

const ALLOWED_SETTINGS_URIS = new Map([
  ["about", "ms-settings:about"],
  ["display", "ms-settings:display"],
  ["sound", "ms-settings:sound"],
  ["network", "ms-settings:network-status"],
  ["bluetooth", "ms-settings:bluetooth"],
  ["power", "ms-settings:powersleep"],
  ["storage", "ms-settings:storagesense"],
  ["updates", "ms-settings:windowsupdate"],
  ["apps", "ms-settings:appsfeatures"],
  ["startup", "ms-settings:startupapps"],
  ["privacy", "ms-settings:privacy"]
]);

export const APP_ADAPTERS = {
  notepad: {
    id: "notepad",
    displayName: "Windows Notepad",
    processMatches: ["notepad.exe"],
    launchExe: "notepad.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F", "CTRL+N"],
    riskNotes: "L2 interactive for editing; saving outside approved workspaces or overwriting existing files requires explicit workspace validation.",
    verificationStrategy: "Read back editor text via UIA TextPattern/ValuePattern or verify saved workspace file hash and PrintWindow pixels."
  },
  explorer: {
    id: "explorer",
    displayName: "File Explorer",
    processMatches: ["explorer.exe"],
    launchExe: "explorer.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "F5", "TAB"],
    riskNotes: "Bulk deletion, recursive overwrite, and system directories are blocked.",
    verificationStrategy: "Verify directory entries on disk via fs.readdir/stat and verify Explorer window HWND/UIA address state."
  },
  edge: {
    id: "edge",
    displayName: "Microsoft Edge",
    processMatches: ["msedge.exe"],
    launchExe: "msedge.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "F5", "TAB"],
    riskNotes: "Headless CDP supports http/https read/navigation/snapshot/screenshot; autonomous sends, purchases, logins, and external submissions are blocked.",
    verificationStrategy: "Verify URL/title/DOM text via browser_snapshot and PNG signature via browser_screenshot."
  },
  settings: {
    id: "settings",
    displayName: "Windows Settings",
    processMatches: ["systemsettings.exe", "applicationframehost.exe"],
    launchExe: "explorer.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["TAB", "UP", "DOWN", "ESC"],
    riskNotes: "Read-only URI navigation and typed system inventory are L0/L2; security, firewall, account, and machine-wide edits are L5-blocked.",
    verificationStrategy: "Verify live Windows state via typed Windows System Manager / CIM queries and UIA inspection."
  },
  vscode: {
    id: "vscode",
    displayName: "Visual Studio Code",
    processMatches: ["code.exe"],
    launchExe: "code.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+F", "CTRL+S", "TAB"],
    riskNotes: "Workspace edits should flow through ULTRON staged diff proposals and owner approval.",
    verificationStrategy: "Verify file contents on disk and test command exit codes."
  }
};

export function listAppAdapters() {
  return Object.values(APP_ADAPTERS).map(({ id, displayName, processMatches, supportsApiCli, supportsUia, safeShortcuts, riskNotes, verificationStrategy }) => ({
    id,
    displayName,
    processMatches,
    supportsApiCli,
    supportsUia,
    safeShortcuts,
    riskNotes,
    verificationStrategy
  }));
}

function assertKillSwitchInactive() {
  if (fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error("ULTRON emergency kill-switch is active; application adapter actions are blocked.");
  }
}

function resolveWorkspaceTarget(workspace = "sample-project", relativePath = "") {
  if (!workspace || path.isAbsolute(workspace) || /^[A-Za-z]:/.test(workspace) || workspace.split(/[\\/]/).some(x => x === "..")) {
    throw new Error("Workspace must be a relative folder under workspaces/projects.");
  }
  const wsRoot = path.resolve(WORKSPACE_ROOT, workspace);
  const wsRel = path.relative(WORKSPACE_ROOT, wsRoot);
  if (wsRel === ".." || wsRel.startsWith(".." + path.sep) || path.isAbsolute(wsRel)) {
    throw new Error("Workspace escapes project root.");
  }
  const target = relativePath ? path.resolve(wsRoot, relativePath) : wsRoot;
  const rel = path.relative(wsRoot, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new Error("Target path escapes workspace.");
  }
  return { wsRoot, target };
}

function spawnDetached(exe, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
    child.on("error", reject);
    const pid = child.pid;
    child.unref();
    resolve({ pid });
  });
}

async function findMatchingWindow(processNames = [], titleContains = "", waitMs = 3000) {
  const deadline = Date.now() + waitMs;
  const procs = processNames.map(p => p.toLowerCase());
  const titleNeedle = String(titleContains || "").toLowerCase();
  while (true) {
    const res = await runWindowsDesktopCommand("windows");
    const list = Array.isArray(res.windows) ? res.windows : [];
    const hit = list.find(w => {
      const img = path.basename(String(w.processPath || "")).toLowerCase();
      const procOk = !procs.length || procs.includes(img);
      const titleOk = !titleNeedle || String(w.title || "").toLowerCase().includes(titleNeedle);
      return procOk && titleOk;
    });
    if (hit) return hit;
    if (Date.now() >= deadline) return null;
    await new Promise(r => setTimeout(r, 250));
  }
}

/**
 * Typed, postcondition-verified workflows across Notepad, Explorer, Edge, and Windows Settings.
 */
export async function runAppAdapterWorkflow({ app, action, params = {} }) {
  assertKillSwitchInactive();
  const id = String(app || "").toLowerCase();
  const act = String(action || "").toLowerCase();
  if (!APP_ADAPTERS[id]) throw new Error("Unsupported application adapter: " + app);

  if (id === "notepad") {
    if (act === "inspect_window") {
      const win = await findMatchingWindow(["notepad.exe"], params.titleContains || "Notepad", Number(params.waitMs) || 500);
      if (!win) return { ok: false, app: id, action: act, error: "No visible Notepad window found in current desktop." };
      const tree = await runWindowsDesktopCommand("uia_tree", { hwnd: win.hwnd, maxDepth: 3, maxNodes: 60 });
      const text = await runWindowsDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: params.target || "Text editor", maxChars: 2000 });
      const capture = params.capture ? await runWindowsDesktopCommand("screen_grab", { hwnd: win.hwnd }) : null;
      return { ok: true, app: id, action: act, window: win, uiaNodeCount: tree.nodeCount || 0, editorText: text, capture };
    }
    if (act === "open_file_and_verify") {
      const { target } = resolveWorkspaceTarget(params.workspace || "sample-project", params.file || "");
      const content = params.content !== undefined ? String(params.content) : null;
      if (content !== null) {
        if (content.length > 50000) throw new Error("Notepad workflow file content exceeds 50 KB.");
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content, "utf8");
      }
      const stat = await fs.stat(target);
      const launched = await spawnDetached("notepad.exe", [target]);
      let win = await findMatchingWindow(["notepad.exe"], path.basename(target), 7500);
      if (!win) {
        win = await findMatchingWindow(["notepad.exe"], "Notepad", 1000);
      }
      let readback = null;
      let capture = null;
      if (win) {
        readback = await runWindowsDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: "Text editor", maxChars: 2000 }).catch(e => ({ ok: false, error: e.message }));
        capture = await runWindowsDesktopCommand("screen_grab", { hwnd: win.hwnd }).catch(e => ({ ok: false, error: e.message }));
      }
      appendAuditEntry({ trustTier: "L2", action: "adapter_notepad_open", actor: "app-adapter", detail: { file: target, hwnd: win?.hwnd || 0 } });
      await logEvent("computer", "Notepad adapter verified workflow", { file: path.basename(target), hwnd: win?.hwnd || 0 });
      return {
        ok: Boolean(stat.isFile()),
        app: id,
        action: act,
        pid: launched.pid,
        file: target,
        fileSize: stat.size,
        windowDetected: Boolean(win),
        window: win,
        uiaReadback: readback,
        capture
      };
    }
    throw new Error("Unsupported Notepad adapter action: " + act);
  }

  if (id === "explorer") {
    if (act === "list_workspace_dir") {
      const { target } = resolveWorkspaceTarget(params.workspace || "sample-project", params.subpath || "");
      const entries = await fs.readdir(target, { withFileTypes: true });
      const items = entries.filter(e => !e.isSymbolicLink()).slice(0, 200).map(e => ({
        name: e.name,
        type: e.isDirectory() ? "directory" : "file"
      }));
      return { ok: true, app: id, action: act, path: target, count: items.length, items };
    }
    if (act === "create_folder_and_verify") {
      const folderName = String(params.folder || "").trim();
      if (!folderName || /[\\/:*?"<>|]/.test(folderName) || folderName.includes("..")) {
        throw new Error("Provide a safe single relative folder name.");
      }
      const { target } = resolveWorkspaceTarget(params.workspace || "sample-project", folderName);
      await fs.mkdir(target, { recursive: true });
      const stat = await fs.stat(target);
      appendAuditEntry({ trustTier: "L1", action: "adapter_explorer_mkdir", actor: "app-adapter", detail: { path: target } });
      return { ok: stat.isDirectory(), app: id, action: act, path: target, verified: stat.isDirectory() };
    }
    if (act === "open_folder") {
      const { target } = resolveWorkspaceTarget(params.workspace || "sample-project", params.subpath || "");
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) throw new Error("Target is not a directory.");
      await spawnDetached("explorer.exe", [target]);
      const win = await findMatchingWindow(["explorer.exe"], path.basename(target), 3000);
      return { ok: true, app: id, action: act, path: target, windowDetected: Boolean(win), window: win };
    }
    throw new Error("Unsupported Explorer adapter action: " + act);
  }

  if (id === "edge") {
    if (act === "research_url") {
      const safeUrl = validateUrl(String(params.url || ""));
      try {
        const opened = await browser_open({ url: safeUrl, timeoutMs: Number(params.timeoutMs) || 15000 });
        const snap = await browser_snapshot({ maxTextLength: 4000, maxLinks: 30, maxFields: 20 });
        const shot = params.screenshot ? await browser_screenshot({ format: "png" }) : null;
        return {
          ok: true,
          app: id,
          action: act,
          url: opened.url,
          title: snap.title,
          textLength: snap.text.length,
          textPreview: snap.text.slice(0, 800),
          linkCount: snap.links.length,
          screenshotBytes: shot?.sizeBytes || 0
        };
      } finally {
        if (params.keepOpen !== true) {
          await browser_close().catch(() => {});
        }
      }
    }
    if (act === "navigate_active") {
      const safeUrl = validateUrl(String(params.url || ""));
      const nav = await browser_navigate({ url: safeUrl, timeoutMs: Number(params.timeoutMs) || 15000 });
      const snap = await browser_snapshot({ maxTextLength: 4000, maxLinks: 30, maxFields: 20 });
      return { ok: true, app: id, action: act, ...nav, textPreview: snap.text.slice(0, 800) };
    }
    throw new Error("Unsupported Edge adapter action: " + act);
  }

  if (id === "settings") {
    if (act === "list_pages") {
      return { ok: true, app: id, action: act, pages: [...ALLOWED_SETTINGS_URIS.keys()] };
    }
    if (act === "open_page") {
      const pageKey = String(params.page || "about").toLowerCase();
      const uri = ALLOWED_SETTINGS_URIS.get(pageKey);
      if (!uri) throw new Error("Unsupported or restricted Settings page: " + pageKey);
      await spawnDetached("explorer.exe", [uri]);
      const win = await findMatchingWindow(["systemsettings.exe", "applicationframehost.exe"], "Settings", 3000);
      appendAuditEntry({ trustTier: "L0", action: "adapter_settings_open", actor: "app-adapter", detail: { page: pageKey, uri } });
      return { ok: true, app: id, action: act, page: pageKey, uri, windowDetected: Boolean(win), window: win };
    }
    throw new Error("Unsupported Settings adapter action: " + act);
  }

  throw new Error("Adapter workflow not implemented for: " + id);
}
