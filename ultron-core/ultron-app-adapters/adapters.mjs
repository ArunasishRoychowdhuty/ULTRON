import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { WORKSPACE_ROOT, DATA_ROOT, logEvent, assertSafeProjectPath } from "../ultron-memory/store.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";
import { runWindowsDesktopCommand } from "../ultron-tools/native-and-agy.mjs";
import {
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_screenshot,
  browser_eval,
  browser_close,
  validateUrl
} from "../ultron-tools/browser-automation.mjs";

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

export function findNotepadPlusPlusExe() {
  const candidates = [
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Notepad++", "notepad++.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Notepad++", "notepad++.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Notepad++", "notepad++.exe")
  ];
  return candidates.find(p => p && fsSync.existsSync(p)) || null;
}

export function findLightweightEditor() {
  return findNotepadPlusPlusExe() || "notepad.exe";
}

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
  "notepad++": {
    id: "notepad++",
    displayName: "Notepad++ (Lightweight Code Editor)",
    processMatches: ["notepad++.exe"],
    launchExe: findNotepadPlusPlusExe() || "notepad++.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F", "CTRL+N"],
    riskNotes: "Lightweight native C++ code editor (~15 MB RAM) preferred for inspecting/editing ULTRON configs, skills, and rules.",
    verificationStrategy: "Verify notepad++.exe window HWND and file contents on disk."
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
  },
  chrome: {
    id: "chrome",
    displayName: "Google Chrome",
    processMatches: ["chrome.exe"],
    launchExe: "chrome.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "CTRL+TAB", "CTRL+SHIFT+TAB", "F5", "TAB"],
    riskNotes: "Use generic UIA and verified window control; account submissions, purchases and sends require separate approval.",
    verificationStrategy: "Re-read the UIA tree and visible window state after navigation or interaction."
  },
  firefox: {
    id: "firefox",
    displayName: "Mozilla Firefox",
    processMatches: ["firefox.exe"],
    launchExe: "firefox.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "CTRL+TAB", "F5", "TAB"],
    riskNotes: "Use generic UIA and verified window control; account submissions, purchases and sends require separate approval.",
    verificationStrategy: "Re-read the UIA tree and visible window state after navigation or interaction."
  },
  word: {
    id: "word",
    displayName: "Microsoft Word",
    processMatches: ["winword.exe"],
    launchExe: "winword.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F", "CTRL+N"],
    riskNotes: "Document edits should use a verified document target and save/readback checks; overwrite or external sharing requires approval.",
    verificationStrategy: "Inspect UIA controls and verify document file state after edits."
  },
  excel: {
    id: "excel",
    displayName: "Microsoft Excel",
    processMatches: ["excel.exe"],
    launchExe: "excel.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F"],
    riskNotes: "Workbook edits must be scoped to the intended workbook; formulas and bulk changes require readback validation.",
    verificationStrategy: "Inspect the workbook window and verify saved workbook state."
  },
  powerpoint: {
    id: "powerpoint",
    displayName: "Microsoft PowerPoint",
    processMatches: ["powerpnt.exe"],
    launchExe: "powerpnt.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "F5", "ESC"],
    riskNotes: "Presentation edits must be scoped to the intended presentation; external sharing requires approval.",
    verificationStrategy: "Inspect slide and pane controls, then verify presentation state."
  },
  paint: {
    id: "paint",
    displayName: "Microsoft Paint",
    processMatches: ["mspaint.exe"],
    launchExe: "mspaint.exe",
    supportsApiCli: false,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z"],
    riskNotes: "Use bounded UIA or coordinate input against a verified foreground window.",
    verificationStrategy: "Capture the target window after drawing or editing."
  },
  calculator: {
    id: "calculator",
    displayName: "Windows Calculator",
    processMatches: ["calculator.exe", "calculatorapp.exe"],
    launchExe: "calc.exe",
    supportsApiCli: false,
    supportsUia: true,
    safeShortcuts: ["ESC", "TAB"],
    riskNotes: "Use visible UIA controls or keyboard input in the verified Calculator window.",
    verificationStrategy: "Read back the displayed result through UIA or screenshot."
  },
  vlc: {
    id: "vlc",
    displayName: "VLC media player",
    processMatches: ["vlc.exe"],
    launchExe: "vlc.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["SPACE", "ESC", "F5"],
    riskNotes: "Playback controls only through the verified application window; file and network operations remain separately scoped.",
    verificationStrategy: "Re-inspect playback controls and window state after each action."
  },
  browser: {
    id: "browser",
    displayName: "Visible Desktop Browser (Edge/Chrome/Firefox/Brave)",
    processMatches: ["msedge.exe", "chrome.exe", "firefox.exe", "brave.exe"],
    launchExe: "msedge.exe",
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "CTRL+TAB", "F5", "SPACE"],
    riskNotes: "Strict http/https URL validation; discovers installed desktop browsers, opens visible tabs with audio, and resolves media playback.",
    verificationStrategy: "Verify installed executable, visible browser window HWND, and active page title."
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
    verificationStrategy,
    genericControl: {
      enabled: true,
      targetRequired: "targetHwnd or a unique app match",
      actions: ["inspect", "uia_tree", "read_text", "capture", "focus", "uia_action", "type_text", "key_combo", "mouse", "minimize", "maximize", "restore"]
    }
  }));
}

function assertKillSwitchInactive() {
  if (fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error("ULTRON emergency kill-switch is active; application adapter actions are blocked.");
  }
}

const ALLOWED_ADAPTER_WRITE_EXTS = new Set([".txt", ".md", ".json", ".log", ".csv", ".yaml", ".yml", ".ini", ".cfg"]);

async function resolveWorkspaceTarget(workspace = "sample-project", relativePath = "") {
  const { root, target } = await assertSafeProjectPath(workspace, relativePath);
  return { wsRoot: root, target };
}

function spawnDetached(exe, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
    let settled = false;
    child.once("error", err => { if (!settled) { settled = true; reject(err); } });
    child.once("spawn", () => {
      if (!settled) {
        settled = true;
        const pid = child.pid;
        child.unref();
        resolve({ pid });
      }
    });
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

const BROWSER_CATALOG = [
  {
    id: "edge",
    name: "Microsoft Edge",
    progIds: ["msedgehtm"],
    processMatches: ["msedge.exe"],
    paths: [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "Application", "msedge.exe")
    ]
  },
  {
    id: "chrome",
    name: "Google Chrome",
    progIds: ["chromehtml"],
    processMatches: ["chrome.exe"],
    paths: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe")
    ]
  },
  {
    id: "firefox",
    name: "Mozilla Firefox",
    progIds: ["firefoxurl"],
    processMatches: ["firefox.exe"],
    paths: [
      "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
      "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe"
    ]
  },
  {
    id: "brave",
    name: "Brave Browser",
    progIds: ["bravehtml"],
    processMatches: ["brave.exe"],
    paths: [
      "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      path.join(process.env.LOCALAPPDATA || "", "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
    ]
  }
];

function queryDefaultBrowserProgId() {
  if (process.platform !== "win32") return Promise.resolve("");
  return new Promise(resolve => {
    execFile(
      "reg.exe",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice", "/v", "ProgId"],
      { windowsHide: true, timeout: 1500 },
      (err, stdout) => {
        if (err || !stdout) return resolve("");
        const m = String(stdout).match(/ProgId\s+REG_SZ\s+([^\r\n]+)/i);
        resolve(m ? m[1].trim().toLowerCase() : "");
      }
    );
  });
}

async function discoverInstalledBrowsers({ dryRun = false } = {}) {
  const [defaultProgId, winRes] = await Promise.all([
    queryDefaultBrowserProgId(),
    dryRun ? Promise.resolve({ windows: [] }) : runWindowsDesktopCommand("windows").catch(() => ({ windows: [] }))
  ]);
  const windows = Array.isArray(winRes?.windows) ? winRes.windows : [];
  const installed = [];
  for (const item of BROWSER_CATALOG) {
    const exe = item.paths.find(p => p && fsSync.existsSync(p)) || "";
    if (!exe) continue;
    const runningWins = windows.filter(w =>
      item.processMatches.includes(path.basename(String(w.processPath || "")).toLowerCase())
    );
    const isDefault = item.progIds.some(pid => defaultProgId.startsWith(pid));
    installed.push({
      id: item.id,
      name: item.name,
      executable: exe,
      isDefault,
      running: runningWins.length > 0,
      visibleWindows: runningWins.filter(w => !w.minimized).map(w => ({ hwnd: w.hwnd, title: w.title }))
    });
  }
  const preferred = installed.find(b => b.isDefault)
    || installed.find(b => b.running)
    || installed[0]
    || null;
  return {
    ok: installed.length > 0,
    defaultBrowser: preferred?.id || "",
    count: installed.length,
    browsers: installed
  };
}

function selectTargetBrowser(discovery, requestedBrowser = "") {
  const reqId = String(requestedBrowser || "").trim().toLowerCase();
  const list = discovery?.browsers || [];
  if (reqId && reqId !== "browser") {
    const exact = list.find(b => b.id === reqId || b.name.toLowerCase().includes(reqId));
    if (exact) return exact;
  }
  return list.find(b => b.isDefault) || list.find(b => b.running) || list[0] || null;
}

async function openUrlInVisibleBrowser({ url, browser = "", expectedTitleHint = "", newWindow = true, dryRun = false }) {
  const safeUrl = validateUrl(String(url || ""));
  const discovery = await discoverInstalledBrowsers({ dryRun });
  const chosen = selectTargetBrowser(discovery, browser);
  if (!chosen) {
    return { ok: false, error: "No supported desktop browser executable (Edge, Chrome, Firefox, Brave) was found on this machine.", discovery };
  }
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      browser: chosen.id,
      browserName: chosen.name,
      executable: chosen.executable,
      url: safeUrl,
      installedBrowsers: discovery.browsers.map(b => b.id),
      defaultBrowser: discovery.defaultBrowser
    };
  }
  const flag = chosen.id === "firefox" ? "-new-window" : "--new-window";
  const args = newWindow ? [flag, safeUrl] : [safeUrl];
  const launched = await spawnDetached(chosen.executable, args);
  const catalogEntry = BROWSER_CATALOG.find(c => c.id === chosen.id);
  const procNames = catalogEntry?.processMatches || [`${chosen.id}.exe`];
  let win = expectedTitleHint
    ? await findMatchingWindow(procNames, expectedTitleHint, 4500)
    : null;
  if (!win) {
    win = await findMatchingWindow(procNames, "", 2000);
  }
  let focusResult = null;
  if (win && !win.minimized) {
    try {
      focusResult = await runWindowsDesktopCommand("focus", { hwnd: win.hwnd });
    } catch (error) {
      focusResult = { ok: false, error: String(error?.message || error) };
    }
  }
  const focusVerified = Boolean(
    win && !win.minimized &&
    focusResult?.ok === true &&
    Number(focusResult.focusedHwnd) === Number(win.hwnd) &&
    Number(focusResult.foregroundHwnd) === Number(win.hwnd)
  );
  return {
    ok: focusVerified,
    pid: launched.pid,
    browser: chosen.id,
    browserName: chosen.name,
    executable: chosen.executable,
    url: safeUrl,
    installedBrowsers: discovery.browsers.map(b => b.id),
    defaultBrowser: discovery.defaultBrowser,
    windowDetected: Boolean(win),
    focusVerified,
    focusForegroundHwnd: Number(focusResult?.foregroundHwnd || 0),
    focusError: focusResult?.error || "",
    window: win
  };
}

async function resolveYoutubeWatchTarget(query) {
  const cleanQuery = String(query || "").trim().slice(0, 180);
  if (!cleanQuery) throw new Error("Provide a song name, video title, or topic to search on YouTube.");
  const guitarIntent = /\b(guitar|piano|instrumental|acoustic)\b/i.test(cleanQuery);
  const needsMusicContext = guitarIntent && !/\b(music|song|instrumental)\b/i.test(cleanQuery);
  const searchQuery = needsMusicContext
    ? cleanQuery + " relaxing instrumental music song"
    : cleanQuery;
  const searchUrl = "https://www.youtube.com/results?search_query=" + encodeURIComponent(searchQuery);
  let resolved = null;
  let relevanceScore = 0;
  try {
    await browser_open({ url: searchUrl, timeoutMs: 12000 });
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise(r => setTimeout(r, 650));
      const evalRes = await browser_eval({
        expression: '(() => Array.from(document.querySelectorAll("ytd-video-renderer, ytd-rich-item-renderer")).slice(0, 24).map(row => { const a = row.querySelector("a#video-title[href*=\\\"/watch?v=\\\"]"); const title = (a?.textContent || a?.getAttribute("aria-label") || a?.getAttribute("title") || "").replace(/\\\\s+/g, " ").trim(); const url = a?.href || ""; const channel = (row.querySelector("#channel-name")?.textContent || "").replace(/\\\\s+/g, " ").trim(); return { title, url, channel }; }).filter(x => x.title && /youtube\\\\.com\\\\/watch\\\\?v=/.test(x.url)))()'
      }).catch(() => null);
      const candidates = Array.isArray(evalRes?.value)
        ? evalRes.value
        : Array.isArray(evalRes) ? evalRes : [];
      if (candidates.length) {
        const queryTokens = [...new Set(cleanQuery.toLowerCase().match(/[a-z0-9]{3,}/g) || [])];
        const scored = candidates.map(item => {
          const title = String(item.title || "").toLowerCase();
          let score = queryTokens.reduce((sum, token) => sum + (title.includes(token) ? 1 : 0), 0);
          for (const term of ["relax", "relaxing", "calm", "instrumental", "acoustic", "guitar", "music", "no talking", "sleep", "study"]) {
            if (title.includes(term)) score += 1;
          }
          if (/(gear|review|under\\s*\\$|pros?\\s+use|buy|comparison|vs\\.?|tutorial|lesson|how to|top\\s+\\d+)/i.test(title)) score -= 8;
          return { ...item, score };
        }).sort((a, b) => b.score - a.score);
        const minimumScore = guitarIntent ? 3 : (queryTokens.length >= 2 ? 2 : 1);
        if (scored[0]?.score >= minimumScore) {
          resolved = scored[0];
          relevanceScore = scored[0].score;
          break;
        }
      }
    }
  } catch {
    // Fall back to the visible search page rather than opening an unrelated video.
  } finally {
    await browser_close().catch(() => {});
  }
  let videoUrl = searchUrl;
  if (resolved?.url) {
    try {
      const u = new URL(resolved.url);
      u.searchParams.set("autoplay", "1");
      videoUrl = validateUrl(u.href);
    } catch {}
  }
  return {
    searchUrl,
    searchQuery,
    videoUrl,
    videoTitle: resolved?.title || "",
    channel: resolved?.channel || "",
    relevanceScore,
    directWatchResolved: Boolean(resolved?.url)
  };
}
/**
 * Typed, postcondition-verified workflows across Calculator, Browser/YouTube, Notepad, Explorer, Edge, and Windows Settings.
 */
export async function runAppAdapterWorkflow({ app, action, params = {} }) {
  assertKillSwitchInactive();
  const id = String(app || "").toLowerCase();
  const act = String(action || "").toLowerCase();
  if (!APP_ADAPTERS[id]) throw new Error("Unsupported application adapter: " + app);

  if (id === "notepad" || id === "notepad++" || id === "notepadpp") {
    const isNpp = id === "notepad++" || id === "notepadpp";
    const procs = isNpp ? ["notepad++.exe"] : ["notepad.exe"];
    const exe = isNpp ? (findNotepadPlusPlusExe() || "notepad++.exe") : "notepad.exe";
    const titleFallback = isNpp ? "Notepad++" : "Notepad";
    if (act === "inspect_window") {
      const win = await findMatchingWindow(procs, params.titleContains || titleFallback, Number(params.waitMs) || 500);
      if (!win) return { ok: false, app: id, action: act, error: `No visible ${titleFallback} window found in current desktop.` };
      const tree = await runWindowsDesktopCommand("uia_tree", { hwnd: win.hwnd, maxDepth: 3, maxNodes: 60 });
      const text = await runWindowsDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: params.target || "Text editor", maxChars: 2000 });
      const capture = params.capture ? await runWindowsDesktopCommand("screen_grab", { hwnd: win.hwnd }) : null;
      return { ok: true, app: id, action: act, window: win, uiaNodeCount: tree.nodeCount || 0, editorText: text, capture };
    }
    if (act === "open_file_and_verify") {
      const { target } = await resolveWorkspaceTarget(params.workspace || "sample-project", params.file || "");
      const content = params.content !== undefined ? String(params.content) : null;
      if (content !== null) {
        if (!ALLOWED_ADAPTER_WRITE_EXTS.has(path.extname(target).toLowerCase())) {
          throw new Error("Direct editor adapter writes only allow safe text/config extensions (.txt, .md, .json, .log, .csv, .yaml, .ini).");
        }
        if (content.length > 50000) throw new Error("Editor workflow file content exceeds 50 KB.");
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content, "utf8");
      }
      const stat = await fs.stat(target);
      const launched = await spawnDetached(exe, [target]);
      let win = await findMatchingWindow(procs, path.basename(target), 7500);
      if (!win) {
        win = await findMatchingWindow(procs, titleFallback, 1000);
      }
      let readback = null;
      let capture = null;
      if (win) {
        readback = await runWindowsDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: "Text editor", maxChars: 2000 }).catch(e => ({ ok: false, error: e.message }));
        capture = await runWindowsDesktopCommand("screen_grab", { hwnd: win.hwnd }).catch(e => ({ ok: false, error: e.message }));
      }
      appendAuditEntry({ trustTier: "L2", action: isNpp ? "adapter_notepadpp_open" : "adapter_notepad_open", actor: "app-adapter", detail: { file: target, hwnd: win?.hwnd || 0 } });
      await logEvent("computer", `${titleFallback} adapter verified workflow`, { file: path.basename(target), hwnd: win?.hwnd || 0 });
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
    throw new Error("Unsupported editor adapter action: " + act);
  }

  if (id === "explorer") {
    if (act === "list_workspace_dir") {
      const { target } = await resolveWorkspaceTarget(params.workspace || "sample-project", params.subpath || "");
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
      const { target } = await resolveWorkspaceTarget(params.workspace || "sample-project", folderName);
      await fs.mkdir(target, { recursive: true });
      const stat = await fs.stat(target);
      appendAuditEntry({ trustTier: "L1", action: "adapter_explorer_mkdir", actor: "app-adapter", detail: { path: target } });
      return { ok: stat.isDirectory(), app: id, action: act, path: target, verified: stat.isDirectory() };
    }
    if (act === "open_folder") {
      const { target } = await resolveWorkspaceTarget(params.workspace || "sample-project", params.subpath || "");
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) throw new Error("Target is not a directory.");
      await spawnDetached("explorer.exe", [target]);
      const win = await findMatchingWindow(["explorer.exe"], path.basename(target), 3000);
      return { ok: true, app: id, action: act, path: target, windowDetected: Boolean(win), window: win };
    }
    throw new Error("Unsupported Explorer adapter action: " + act);
  }

  if (id === "browser" || id === "edge" || id === "chrome" || id === "firefox") {
    if (act === "discover_browsers") {
      const discovery = await discoverInstalledBrowsers({ dryRun: Boolean(params.dryRun) });
      if (params.dryRun) {
        return { ok: true, dryRun: true, app: id, action: act, ...discovery };
      }
      return { app: id, action: act, ...discovery };
    }
    if (act === "open_url_visible") {
      const urlArg = String(params.url || params.link || "").trim();
      if (!urlArg) throw new Error("Provide a valid http/https URL in params.url.");
      const parsedHost = (() => { try { return new URL(urlArg).hostname.replace(/^www\./i, "").split(".")[0]; } catch { return ""; } })();
      const opened = await openUrlInVisibleBrowser({
        url: urlArg,
        browser: String(params.browser || (id !== "browser" ? id : "")),
        expectedTitleHint: parsedHost,
        newWindow: params.newWindow !== false,
        dryRun: Boolean(params.dryRun)
      });
      if (!params.dryRun && opened.ok) {
        appendAuditEntry({ trustTier: "L2", action: "adapter_browser_open_visible", actor: "app-adapter", detail: { browser: opened.browser, url: opened.url, hwnd: opened.window?.hwnd || 0 } });
        await logEvent("computer", "Browser visible URL opened", { browser: opened.browser, url: opened.url, hwnd: opened.window?.hwnd || 0 });
      }
      return { app: id, action: act, ...opened };
    }
    if (act === "youtube_play") {
      const query = String(params.query ?? params.song ?? params.video ?? params.title ?? params.text ?? "").trim();
      if (!query) throw new Error("Provide params.query (song or video name) for youtube_play.");
      const requestedBrowser = String(params.browser || (id !== "browser" ? id : ""));
      if (params.dryRun) {
        const discovery = await discoverInstalledBrowsers({ dryRun: true });
        const chosen = selectTargetBrowser(discovery, requestedBrowser);
        return {
          ok: true,
          dryRun: true,
          app: id,
          action: act,
          browser: chosen?.id || "edge",
          query,
          playbackStarted: false,
          playbackVerified: false,
          playbackStatus: "not_run_dry_run",
          searchUrl: "https://www.youtube.com/results?search_query=" + encodeURIComponent(query)
        };
      }
      const yt = await resolveYoutubeWatchTarget(query);
      const targetUrl = yt.directWatchResolved ? yt.videoUrl : yt.searchUrl;
      const opened = await openUrlInVisibleBrowser({
        url: targetUrl,
        browser: requestedBrowser,
        expectedTitleHint: "YouTube",
        newWindow: true,
        dryRun: false
      });
      if (opened.ok) {
        appendAuditEntry({
          trustTier: "L2",
          action: "adapter_youtube_play",
          actor: "app-adapter",
          detail: {
            browser: opened.browser,
            query,
            targetUrl,
            directWatchResolved: yt.directWatchResolved,
            focusVerified: opened.focusVerified,
            hwnd: opened.window?.hwnd || 0
          }
        });
        await logEvent("computer", yt.directWatchResolved
          ? "YouTube video page opened; playback not yet verified"
          : "YouTube search results opened; no relevant video auto-selected", {
          query,
          videoTitle: yt.videoTitle,
          videoUrl: yt.videoUrl,
          searchUrl: yt.searchUrl,
          browser: opened.browser,
          focusVerified: opened.focusVerified
        });
      }
      return {
        app: id,
        action: act,
        ok: Boolean(opened.ok),
        videoOpened: Boolean(opened.ok && yt.directWatchResolved),
        searchOpened: Boolean(opened.ok && !yt.directWatchResolved),
        playbackStarted: false,
        playbackVerified: false,
        playbackStatus: "unverified",
        browser: opened.browser,
        browserName: opened.browserName,
        query,
        searchQuery: yt.searchQuery,
        videoTitle: yt.videoTitle,
        channel: yt.channel,
        videoUrl: yt.videoUrl,
        searchUrl: yt.searchUrl,
        directWatchResolved: yt.directWatchResolved,
        relevanceScore: yt.relevanceScore,
        focusVerified: opened.focusVerified,
        windowTitle: opened.window?.title || "",
        windowHwnd: opened.window?.hwnd || 0,
        focusError: opened.focusError || ""
      };
    }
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
    if (act === "list_pages" || act === "list" || act === "pages") {
      return { ok: true, app: id, action: "list_pages", pages: [...ALLOWED_SETTINGS_URIS.keys()] };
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

  if (id === "calculator") {
    if (act === "calculate" || act === "compute") {
      const rawExpr = String(params.expression ?? params.expr ?? params.value ?? params.text ?? params.formula ?? params.input ?? params.query ?? "").trim();
      const expr = rawExpr.replace(/\s+/g, "").replace(/[×x]/gi, "*").replace(/÷/g, "/");
      if (!expr || expr.length > 64 || !/^[0-9+\-*/().%=]+$/.test(expr)) {
        throw new Error("Pass params: {\"expression\":\"1000 - 500\"} for calculator arithmetic (digits and + - * / ( ) . % =).");
      }
      const keySeq = expr.endsWith("=") ? expr : expr + "=";
      if (params.dryRun) {
        return { ok: true, dryRun: true, app: id, action: act, expression: rawExpr, keySequence: keySeq };
      }
      const findCalcWindow = async () => {
        const res = await runWindowsDesktopCommand("windows");
        const list = Array.isArray(res?.windows) ? res.windows : [];
        const matches = list.filter(w => {
          const title = String(w.title || "").trim().toLowerCase();
          const img = path.basename(String(w.processPath || "")).toLowerCase();
          return (title === "calculator" || title.startsWith("calculator")) &&
            ["applicationframehost.exe", "calculator.exe", "calculatorapp.exe"].includes(img);
        });
        return matches.find(w => !w.minimized) || matches[0] || null;
      };
      let win = await findCalcWindow();
      const wasMissingOrMinimized = !win || win.minimized;
      if (win?.minimized) {
        await runWindowsDesktopCommand("manage_window", { hwnd: win.hwnd, action: "restore", purpose: "Restore minimized Calculator window" }).catch(() => {});
      }
      if (!win || win.minimized) {
        await spawnDetached("calc.exe", []).catch(() => {});
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 250));
          const candidate = await findCalcWindow();
          if (candidate && !candidate.minimized) {
            win = candidate;
            break;
          }
          if (candidate) win = candidate;
        }
      }
      if (!win || win.minimized) {
        return { ok: false, app: id, action: act, error: "Windows Calculator window could not be restored cleanly in the interactive desktop." };
      }
      const focusRes = await runWindowsDesktopCommand("focus", { hwnd: win.hwnd });
      if (!focusRes?.ok) {
        return { ok: false, app: id, action: act, hwnd: win.hwnd, error: focusRes?.error || "Could not focus Calculator window." };
      }
      if (wasMissingOrMinimized) {
        await new Promise(r => setTimeout(r, 250));
      }
      await runWindowsDesktopCommand("key_combo", { targetHwnd: win.hwnd, combo: "ESC", purpose: "Clear previous Calculator state" }).catch(() => {});
      const typed = await runWindowsDesktopCommand("type_text", {
        targetHwnd: win.hwnd,
        text: keySeq,
        purpose: "Enter arithmetic expression in Windows Calculator"
      });
      let resultNode = null;
      let exprNode = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise(r => setTimeout(r, attempt === 0 ? 220 : 200));
        const tree = await runWindowsDesktopCommand("uia_tree", { hwnd: win.hwnd, maxDepth: 4, maxNodes: 120 }).catch(() => null);
        const nodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
        resultNode = nodes.find(n => n.automationId === "CalculatorResults")
          || nodes.find(n => /^Display is\b/i.test(String(n.name || "")));
        exprNode = nodes.find(n => n.automationId === "CalculatorExpression");
        if (resultNode?.name) break;
      }
      const rawDisplay = String(resultNode?.name || "").trim();
      const parsedValue = rawDisplay.replace(/^Display is\s+/i, "").trim();
      appendAuditEntry({
        trustTier: "L2",
        action: "adapter_calculator_compute",
        actor: "app-adapter",
        detail: { hwnd: win.hwnd, expression: rawExpr, displayText: rawDisplay, value: parsedValue }
      });
      await logEvent("computer", "Calculator adapter computed expression", { expression: rawExpr, result: parsedValue || rawDisplay, hwnd: win.hwnd });
      return {
        ok: Boolean(typed?.ok && (parsedValue || rawDisplay)),
        app: id,
        action: act,
        hwnd: win.hwnd,
        expression: rawExpr,
        expressionDisplay: String(exprNode?.name || "").replace(/^Expression is\s+/i, "").trim(),
        displayText: rawDisplay,
        result: parsedValue || rawDisplay
      };
    }
    throw new Error("Unsupported Calculator adapter action: " + act);
  }

  throw new Error("Adapter workflow not implemented for: " + id);
}
