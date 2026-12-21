import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { spawnDetached } from "../system/process-utils.mjs";
import { LINUX_CHROMIUM_BROWSER_PATHS } from "../tools/browser-paths.mjs";
import { WORKSPACE_ROOT, DATA_ROOT, logEvent, assertSafeProjectPath, assertKillSwitchInactive as _assertKs } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { runLinuxDesktopCommand } from "../tools/native-and-agy.mjs";
import {
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_screenshot,
  browser_eval,
  browser_close,
  validateUrl
} from "../tools/browser-automation.mjs";

const ALLOWED_SETTINGS_PANELS = new Map([
  ["about", "info-overview"],
  ["display", "display"],
  ["sound", "sound"],
  ["network", "network"],
  ["bluetooth", "bluetooth"],
  ["power", "power"],
  ["storage", "usage"],
  ["updates", "system"],
  ["apps", "applications"],
  ["startup", "applications"],
  ["privacy", "privacy"],
  ["wifi", "wifi"]
]);

const LINUX_EDITORS = [
  "/usr/bin/gnome-text-editor",
  "/usr/bin/gedit",
  "/usr/bin/kate",
  "/usr/bin/mousepad",
  "/usr/bin/xed",
  "/usr/bin/code",
  "/snap/bin/code",
  "/usr/bin/xdg-open"
];

const LINUX_FILE_MANAGERS = [
  "/usr/bin/nautilus",
  "/usr/bin/dolphin",
  "/usr/bin/thunar",
  "/usr/bin/nemo",
  "/usr/bin/pcmanfm",
  "/usr/bin/xdg-open"
];

const LINUX_CALCULATORS = [
  "/usr/bin/gnome-calculator",
  "/usr/bin/kcalc",
  "/usr/bin/galculator",
  "/usr/bin/mate-calc"
];

function firstExisting(candidates, fallback) {
  return candidates.find(p => p && fsSync.existsSync(p)) || fallback;
}

export function findLightweightEditor() {
  return firstExisting(LINUX_EDITORS, "xdg-open");
}

export function findLinuxFileManager() {
  return firstExisting(LINUX_FILE_MANAGERS, "xdg-open");
}

export function findLinuxCalculator() {
  return firstExisting(LINUX_CALCULATORS, "gnome-calculator");
}

export const APP_ADAPTERS = {
  editor: {
    id: "editor",
    displayName: "Linux Text Editor (GNOME Text Editor / gedit / Kate)",
    processMatches: ["gnome-text-editor", "gedit", "kate", "mousepad", "xed"],
    launchExe: findLightweightEditor(),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F", "CTRL+N"],
    riskNotes: "L2 interactive for editing; saving outside approved workspaces or overwriting existing files requires explicit workspace validation.",
    verificationStrategy: "Read back editor text via AT-SPI2 or verify saved workspace file hash on disk."
  },
  files: {
    id: "files",
    displayName: "Linux Files Manager (Nautilus / Dolphin / Thunar)",
    processMatches: ["nautilus", "dolphin", "thunar", "nemo", "pcmanfm"],
    launchExe: findLinuxFileManager(),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "F5", "TAB"],
    riskNotes: "Bulk deletion, recursive overwrite, and protected system directories (/etc, /usr, /boot) are blocked.",
    verificationStrategy: "Verify directory entries on disk via fs.readdir/stat and verify window title via AT-SPI2."
  },
  edge: {
    id: "edge",
    displayName: "Microsoft Edge for Linux",
    processMatches: ["msedge", "microsoft-edge", "microsoft-edge-stable"],
    launchExe: firstExisting(["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"], "microsoft-edge"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "F5", "TAB"],
    riskNotes: "Headless CDP supports http/https read/navigation/snapshot/screenshot; autonomous sends, purchases, logins, and external submissions are blocked.",
    verificationStrategy: "Verify URL/title/DOM text via browser_snapshot and PNG signature via browser_screenshot."
  },
  settings: {
    id: "settings",
    displayName: "Linux Settings (GNOME Control Center)",
    processMatches: ["gnome-control-center", "systemsettings"],
    launchExe: firstExisting(["/usr/bin/gnome-control-center", "/usr/bin/systemsettings"], "gnome-control-center"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["TAB", "UP", "DOWN", "ESC"],
    riskNotes: "Read-only panel navigation and typed system inventory are L0/L2; security, firewall, account, and root machine-wide edits are L5-blocked.",
    verificationStrategy: "Verify live Linux state via typed Linux System Manager (sysfs/PipeWire/systemd/APT) and AT-SPI2 inspection."
  },
  vscode: {
    id: "vscode",
    displayName: "Visual Studio Code",
    processMatches: ["code", "code-insiders"],
    launchExe: firstExisting(["/usr/bin/code", "/snap/bin/code"], "code"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+F", "CTRL+S", "TAB"],
    riskNotes: "Workspace edits should flow through ULTRON staged diff proposals and owner approval.",
    verificationStrategy: "Verify file contents on disk and test command exit codes."
  },
  chrome: {
    id: "chrome",
    displayName: "Google Chrome / Chromium",
    processMatches: ["chrome", "google-chrome", "chromium", "chromium-browser"],
    launchExe: firstExisting(["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"], "google-chrome"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "CTRL+TAB", "CTRL+SHIFT+TAB", "F5", "TAB"],
    riskNotes: "Use AT-SPI2 and verified window control; account submissions, purchases and sends require separate approval.",
    verificationStrategy: "Re-read the AT-SPI2 tree and visible window state after navigation or interaction."
  },
  firefox: {
    id: "firefox",
    displayName: "Mozilla Firefox",
    processMatches: ["firefox", "firefox-esr", "firefox-bin"],
    launchExe: firstExisting(["/usr/bin/firefox", "/snap/bin/firefox", "/usr/lib/firefox/firefox"], "firefox"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "CTRL+TAB", "F5", "TAB"],
    riskNotes: "Use AT-SPI2 and verified window control; account submissions, purchases and sends require separate approval.",
    verificationStrategy: "Re-read the AT-SPI2 tree and visible window state after navigation or interaction."
  },
  writer: {
    id: "writer",
    displayName: "LibreOffice Writer",
    processMatches: ["soffice.bin", "libreoffice"],
    launchExe: firstExisting(["/usr/bin/libreoffice", "/usr/bin/lowriter"], "libreoffice"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F", "CTRL+N"],
    riskNotes: "Document edits should use a verified document target and save/readback checks; overwrite or external sharing requires approval.",
    verificationStrategy: "Inspect AT-SPI2 controls and verify document file state after edits."
  },
  calc: {
    id: "calc",
    displayName: "LibreOffice Calc",
    processMatches: ["soffice.bin", "libreoffice"],
    launchExe: firstExisting(["/usr/bin/libreoffice", "/usr/bin/localc"], "libreoffice"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+F"],
    riskNotes: "Spreadsheet edits must be scoped to the intended workbook; formulas and bulk changes require readback validation.",
    verificationStrategy: "Inspect the workbook window and verify saved file state."
  },
  impress: {
    id: "impress",
    displayName: "LibreOffice Impress",
    processMatches: ["soffice.bin", "libreoffice"],
    launchExe: firstExisting(["/usr/bin/libreoffice", "/usr/bin/loimpress"], "libreoffice"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "F5", "ESC"],
    riskNotes: "Presentation edits must be scoped to the intended presentation; external sharing requires approval.",
    verificationStrategy: "Inspect slide and pane controls via AT-SPI2, then verify presentation state."
  },
  gimp: {
    id: "gimp",
    displayName: "GIMP Image Editor",
    processMatches: ["gimp", "gimp-2.10", "gimp-3.0"],
    launchExe: firstExisting(["/usr/bin/gimp", "/snap/bin/gimp"], "gimp"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z"],
    riskNotes: "Use bounded AT-SPI2 or CLI-Anything harness against verified workspace paths.",
    verificationStrategy: "Verify output image file existence and non-zero size on disk."
  },
  calculator: {
    id: "calculator",
    displayName: "GNOME Calculator",
    processMatches: ["gnome-calculator", "kcalc", "galculator", "mate-calc"],
    launchExe: findLinuxCalculator(),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["ESC", "TAB"],
    riskNotes: "Use visible AT-SPI2 controls in the verified Calculator window.",
    verificationStrategy: "Read back the displayed result through AT-SPI2."
  },
  vlc: {
    id: "vlc",
    displayName: "VLC media player",
    processMatches: ["vlc"],
    launchExe: firstExisting(["/usr/bin/vlc", "/snap/bin/vlc"], "vlc"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["SPACE", "ESC", "F5"],
    riskNotes: "Playback controls only through the verified application window; file and network operations remain separately scoped.",
    verificationStrategy: "Re-inspect playback controls and window state after each action."
  },
  browser: {
    id: "browser",
    displayName: "Visible Linux Desktop Browser (Firefox/Chrome/Chromium/Edge/Brave)",
    processMatches: ["firefox", "firefox-esr", "chrome", "google-chrome", "chromium", "chromium-browser", "msedge", "microsoft-edge", "brave", "brave-browser"],
    launchExe: firstExisting(["/usr/bin/firefox", "/snap/bin/firefox", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/microsoft-edge"], "firefox"),
    supportsApiCli: true,
    supportsUia: true,
    safeShortcuts: ["CTRL+L", "CTRL+F", "CTRL+TAB", "F5", "SPACE"],
    riskNotes: "Strict http/https URL validation; discovers installed Linux desktop browsers and opens visible tabs.",
    verificationStrategy: "Verify installed executable, visible browser window via AT-SPI2, and active page title."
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

const assertKillSwitchInactive = () => _assertKs("application adapter");

const ALLOWED_ADAPTER_WRITE_EXTS = new Set([".txt", ".md", ".json", ".log", ".csv", ".yaml", ".yml", ".ini", ".cfg"]);

async function resolveWorkspaceTarget(workspace = "sample-project", relativePath = "") {
  const { root, target } = await assertSafeProjectPath(workspace, relativePath);
  return { wsRoot: root, target };
}

async function findMatchingWindow(processNames = [], titleContains = "", waitMs = 3000) {
  const deadline = Date.now() + waitMs;
  const procs = processNames.map(p => p.toLowerCase());
  const titleNeedle = String(titleContains || "").toLowerCase();
  while (true) {
    const res = await runLinuxDesktopCommand("windows");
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
    id: "firefox",
    name: "Mozilla Firefox",
    desktopMatches: ["firefox"],
    processMatches: ["firefox", "firefox-esr", "firefox-bin"],
    paths: [
      "/usr/bin/firefox",
      "/snap/bin/firefox",
      "/usr/lib/firefox/firefox"
    ]
  },
  {
    id: "chrome",
    name: "Google Chrome / Chromium",
    desktopMatches: ["google-chrome", "chromium"],
    processMatches: ["chrome", "google-chrome", "chromium", "chromium-browser"],
    paths: LINUX_CHROMIUM_BROWSER_PATHS
  },
  {
    id: "edge",
    name: "Microsoft Edge for Linux",
    desktopMatches: ["microsoft-edge"],
    processMatches: ["msedge", "microsoft-edge", "microsoft-edge-stable"],
    paths: [
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
      "/opt/microsoft/msedge/msedge"
    ]
  },
  {
    id: "brave",
    name: "Brave Browser",
    desktopMatches: ["brave-browser", "brave"],
    processMatches: ["brave", "brave-browser"],
    paths: [
      "/usr/bin/brave-browser",
      "/snap/bin/brave"
    ]
  },
  {
    id: "obscura",
    name: "Obscura Browser",
    desktopMatches: ["obscura"],
    processMatches: ["obscura", "obscura-worker"],
    paths: [
      "/usr/local/bin/obscura",
      "/usr/bin/obscura",
      path.join(os.homedir(), ".local", "bin", "obscura")
    ]
  }
];

function queryDefaultBrowserDesktop() {
  return new Promise(resolve => {
    execFile(
      "xdg-settings",
      ["get", "default-web-browser"],
      { timeout: 1500 },
      (err, stdout) => {
        if (err || !stdout) return resolve("");
        resolve(String(stdout).trim().toLowerCase());
      }
    );
  });
}

async function discoverInstalledBrowsers({ dryRun = false } = {}) {
  const [defaultDesktop, winRes] = await Promise.all([
    queryDefaultBrowserDesktop(),
    dryRun
      ? Promise.resolve({ windows: [] })
      : runLinuxDesktopCommand("windows").catch(() => ({ windows: [] }))
  ]);
  const windows = Array.isArray(winRes?.windows) ? winRes.windows : [];
  const installed = [];
  for (const item of BROWSER_CATALOG) {
    const exe = item.paths.find(p => p && fsSync.existsSync(p)) || "";
    if (!exe) continue;
    const runningWins = windows.filter(w =>
      item.processMatches.includes(path.basename(String(w.processPath || "")).toLowerCase())
    );
    const isDefault = item.desktopMatches.some(m => defaultDesktop.includes(m));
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
    return { ok: false, error: "No supported Linux desktop browser executable (Firefox, Chrome, Chromium, Edge, Brave) was found on this machine.", discovery };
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
  const procNames = catalogEntry?.processMatches || [chosen.id];
  let win = expectedTitleHint
    ? await findMatchingWindow(procNames, expectedTitleHint, 4500)
    : null;
  if (!win) {
    win = await findMatchingWindow(procNames, "", 2000);
  }
  let focusResult = null;
  if (win && !win.minimized) {
    try {
      focusResult = await runLinuxDesktopCommand("focus", { hwnd: win.hwnd });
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
 * Typed, postcondition-verified Linux workflows across Calculator, Browser/YouTube, Text Editor, Files, and Settings.
 */
export async function runAppAdapterWorkflow({ app, action, params = {} }) {
  assertKillSwitchInactive();
  const id = String(app || "").toLowerCase();
  const act = String(action || "").toLowerCase();
  if (!APP_ADAPTERS[id]) throw new Error("Unsupported application adapter: " + app);

  if (id === "editor") {
    const procs = APP_ADAPTERS.editor.processMatches;
    const exe = findLightweightEditor();
    const titleFallback = path.basename(exe);
    if (act === "inspect_window") {
      const win = await findMatchingWindow(procs, params.titleContains || "", Number(params.waitMs) || 500);
      if (!win) return { ok: false, app: id, action: act, error: "No visible Linux text editor window found in current desktop." };
      const tree = await runLinuxDesktopCommand("uia_tree", { hwnd: win.hwnd, maxDepth: 3, maxNodes: 60 });
      const text = await runLinuxDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: params.target || "text", maxChars: 2000 });
      const capture = params.capture ? await runLinuxDesktopCommand("screen_grab", { hwnd: win.hwnd }).catch(e => ({ ok: false, error: e.message })) : null;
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
      let win = await findMatchingWindow(procs, path.basename(target), 5000);
      if (!win) {
        win = await findMatchingWindow(procs, "", 1000);
      }
      let readback = null;
      let capture = null;
      if (win) {
        readback = await runLinuxDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: "text", maxChars: 2000 }).catch(e => ({ ok: false, error: e.message }));
        capture = await runLinuxDesktopCommand("screen_grab", { hwnd: win.hwnd }).catch(e => ({ ok: false, error: e.message }));
      }
      appendAuditEntry({ trustTier: "L2", action: "adapter_editor_open", actor: "app-adapter", detail: { file: target, editor: titleFallback, hwnd: win?.hwnd || 0 } });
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

  if (id === "files") {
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
      appendAuditEntry({ trustTier: "L1", action: "adapter_files_mkdir", actor: "app-adapter", detail: { path: target } });
      return { ok: stat.isDirectory(), app: id, action: act, path: target, verified: stat.isDirectory() };
    }
    if (act === "open_folder") {
      const { target } = await resolveWorkspaceTarget(params.workspace || "sample-project", params.subpath || "");
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) throw new Error("Target is not a directory.");
      const fm = findLinuxFileManager();
      await spawnDetached(fm, [target]);
      const win = await findMatchingWindow(APP_ADAPTERS.files.processMatches, path.basename(target), 3000);
      return { ok: true, app: id, action: act, path: target, launcher: fm, windowDetected: Boolean(win), window: win };
    }
    throw new Error("Unsupported Files adapter action: " + act);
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
    throw new Error("Unsupported browser adapter action: " + act);
  }

  if (id === "settings") {
    if (act === "list_pages" || act === "list" || act === "pages") {
      return { ok: true, app: id, action: "list_pages", pages: [...ALLOWED_SETTINGS_PANELS.keys()] };
    }
    if (act === "open_page") {
      const pageKey = String(params.page || "about").toLowerCase();
      const panel = ALLOWED_SETTINGS_PANELS.get(pageKey);
      if (!panel) throw new Error("Unsupported or restricted Settings page: " + pageKey);
      const launched = await spawnDetached(APP_ADAPTERS.settings.launchExe, [panel]);
      const win = await findMatchingWindow(APP_ADAPTERS.settings.processMatches, "Settings", 3000);
      appendAuditEntry({ trustTier: "L0", action: "adapter_settings_open", actor: "app-adapter", detail: { page: pageKey, panel } });
      return { ok: Boolean(launched?.pid), app: id, action: act, page: pageKey, panel, windowDetected: Boolean(win), window: win };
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
      const calcProcs = APP_ADAPTERS.calculator.processMatches;
      const findCalcWindow = async () => {
        const res = await runLinuxDesktopCommand("windows");
        const list = Array.isArray(res?.windows) ? res.windows : [];
        const matches = list.filter(w => {
          const title = String(w.title || "").trim().toLowerCase();
          const img = path.basename(String(w.processPath || "")).toLowerCase();
          return title.includes("calculator") || calcProcs.includes(img);
        });
        return matches.find(w => !w.minimized) || matches[0] || null;
      };
      let win = await findCalcWindow();
      const wasMissingOrMinimized = !win || win.minimized;
      if (win?.minimized) {
        await runLinuxDesktopCommand("manage_window", { hwnd: win.hwnd, action: "restore", purpose: "Restore minimized Calculator window" }).catch(() => {});
      }
      if (!win || win.minimized) {
        await spawnDetached(findLinuxCalculator(), []).catch(() => {});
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
        return { ok: false, app: id, action: act, error: "Linux Calculator window could not be detected via AT-SPI2 in the current desktop session." };
      }
      const focusRes = await runLinuxDesktopCommand("focus", { hwnd: win.hwnd });
      if (!focusRes?.ok) {
        return { ok: false, app: id, action: act, hwnd: win.hwnd, error: focusRes?.error || "Could not focus Calculator window." };
      }
      if (wasMissingOrMinimized) {
        await new Promise(r => setTimeout(r, 250));
      }
      await runLinuxDesktopCommand("key_combo", { targetHwnd: win.hwnd, combo: "ESC", purpose: "Clear previous Calculator state" }).catch(() => {});
      const typed = await runLinuxDesktopCommand("type_text", {
        targetHwnd: win.hwnd,
        text: keySeq,
        purpose: "Enter arithmetic expression in Linux Calculator"
      });
      if (!typed?.ok) {
        return {
          ok: false,
          app: id,
          action: act,
          hwnd: win.hwnd,
          expression: rawExpr,
          error: typed?.error || "Desktop synthetic text input is blocked or unsupported in the current display session."
        };
      }
      const readback = await runLinuxDesktopCommand("uia_read_text", { hwnd: win.hwnd, target: "", maxChars: 1000 }).catch(() => null);
      const rawDisplay = String(readback?.text || "").trim();
      appendAuditEntry({
        trustTier: "L2",
        action: "adapter_calculator_compute",
        actor: "app-adapter",
        detail: { hwnd: win.hwnd, expression: rawExpr, displayText: rawDisplay }
      });
      await logEvent("computer", "Calculator adapter computed expression", { expression: rawExpr, result: rawDisplay, hwnd: win.hwnd });
      return {
        ok: Boolean(typed?.ok && rawDisplay),
        app: id,
        action: act,
        hwnd: win.hwnd,
        expression: rawExpr,
        displayText: rawDisplay,
        result: rawDisplay
      };
    }
    throw new Error("Unsupported Calculator adapter action: " + act);
  }

  throw new Error("Adapter workflow not implemented for: " + id);
}
