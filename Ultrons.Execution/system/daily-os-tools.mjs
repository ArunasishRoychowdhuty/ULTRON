import { spawnDetached } from "./process-utils.mjs";
import { getNativeProcessSnapshot } from "../desktop/native-client.mjs";
import { nativeListUserDir, nativeScanDesktopApps } from "../engines/native-fast/index.mjs";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, WORKSPACE_ROOT, assertNoSymlinkPath, logEvent, readJson, resolveVenvBin, resolveVenvPython } from "../../Ultrons.Memory/store/store.mjs";
import { getExecutionModeSync } from "../../Ultrons.Security/policy/mode-store.mjs";
import { unloadOllamaModels } from "../../Ultrons.Brain/model-router/providers.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";

const spawnAppDetached = (exe, args = []) => spawnDetached(exe, args, { windowsHide: true });
import { findLightweightEditor } from "../app-adapters/adapters.mjs";
import {
  assertKillSwitchInactive,
  parseJsonOutput,
  runTypedExe
} from "./linux-manager.mjs";

const USER_FOLDER_SCOPES = new Set(["desktop", "downloads", "documents"]);
const AUTONOMOUS_EXTRA_SCOPES = new Set(["home", "projects", "tmp", "custom"]);
const SENSITIVE_FILE_NAME_RE = /(?:^\.env(?:\.|$)|id_rsa|id_ed25519|\.(?:pem|pfx|p12|key|secret)$)/i;
const SENSITIVE_PATH_RE = /(?:^|\/)(?:\.ssh|\.gnupg|(?:Ultrons\.Security\/policy|Ultrons.Execution\/policy)|shadow|gshadow|sudoers)(?:\/|$)/i;
const BLOCKED_LAUNCH_RE = /(?:^|[\s/_-])(?:bash|sh|zsh|fish|dash|csh|tcsh|sudo|pkexec|su|chroot|systemctl|apt|apt-get|dpkg|gparted|synaptic|gnome-terminal|konsole|kitty|alacritty|xterm|ptyxis|uninstall|uninst)\b/i;
const BLOCKED_TERMINAL_SAFE_AUTONOMOUS_RE = /(?:^|[\s/_-])(?:bash|sh|zsh|fish|dash|csh|tcsh|sudo|pkexec|su|chroot|systemctl|apt|apt-get|dpkg|gparted|synaptic|uninstall|uninst)\b/i;
const BLOCKED_LAUNCH_EXT_RE = /\.(?:sh|bash|zsh|bat|cmd|ps1|py|pl|rb|url|html?)$/i;
const SAFE_PACKAGE_QUERY_RE = /^[A-Za-z0-9._+\- ]{1,100}$/;
const SAFE_PACKAGE_ID_RE = /^[a-z0-9][a-z0-9.+_-]{1,120}$/i;

const PROTECTED_PROCESS_NAMES = new Set([
  "systemd",
  "init",
  "dbus-daemon",
  "gnome-shell",
  "mutter",
  "xwayland",
  "wayland",
  "sshd",
  "pulseaudio",
  "pipewire",
  "wireplumber",
  "udev",
  "systemd-journald",
  "systemd-logind",
  "networkmanager",
  "polkitd"
]);

const APP_PRESETS = Object.freeze({
  editor: { name: "Text Editor", getTarget: () => findLightweightEditor(), kind: "desktop" },
  calculator: { name: "Calculator", target: "gnome-calculator", kind: "desktop" },
  calc: { name: "Calculator", target: "gnome-calculator", kind: "desktop" },
  files: { name: "Files", target: "nautilus", kind: "desktop" },
  firefox: { name: "Mozilla Firefox", target: "firefox", kind: "desktop" },
  edge: { name: "Microsoft Edge", target: "microsoft-edge", kind: "desktop" },
  chrome: { name: "Google Chrome", target: "google-chrome", kind: "desktop" },
  vscode: { name: "Visual Studio Code", target: "code", kind: "desktop" },
  gimp: { name: "GIMP", target: "gimp", kind: "desktop" },
  vlc: { name: "VLC media player", target: "vlc", kind: "desktop" },
  store: { name: "App Center", target: "snap-store", kind: "desktop" }
});

let cachedUserRoots = null;
let cachedApps = { at: 0, items: [] };

function isPathInsideOrSame(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

function isStrictSubpath(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function assertCleanRelativePath(relPath, { allowEmpty = false, label = "path" } = {}) {
  const raw = String(relPath ?? "").replace(/\0/g, "").trim();
  if (!raw || raw === ".") {
    if (allowEmpty) return "";
    throw new Error(`A non-empty relative ${label} is required.`);
  }
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("/")) {
    throw new Error(`${label} must be relative to the selected user folder.`);
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (!parts.length && !allowEmpty) {
    throw new Error(`A non-empty relative ${label} is required.`);
  }
  if (parts.some(p => p === "." || p === "..")) {
    throw new Error(`${label} cannot contain '.' or '..' segments.`);
  }
  return parts.join(path.sep);
}

function assertNotSensitiveFileName(relPath) {
  const base = path.basename(String(relPath || ""));
  if (base && SENSITIVE_FILE_NAME_RE.test(base)) {
    throw new Error("Access to key, certificate, or .env secret files is blocked.");
  }
}

/**
 * Resolves Linux XDG Desktop, Downloads, and Documents paths.
 */
export async function getUserFolderRoots(rootsOverride = null) {
  if (rootsOverride && typeof rootsOverride === "object") {
    return {
      desktop: path.resolve(String(rootsOverride.desktop || "")),
      downloads: path.resolve(String(rootsOverride.downloads || "")),
      documents: path.resolve(String(rootsOverride.documents || ""))
    };
  }
  if (cachedUserRoots) return cachedUserRoots;
  const fallback = {
    desktop: path.join(os.homedir(), "Desktop"),
    downloads: path.join(os.homedir(), "Downloads"),
    documents: path.join(os.homedir(), "Documents")
  };
  const xdgDir = async key => {
    const res = await runTypedExe("xdg-user-dir", [key], 2000).catch(() => ({ code: 1, stdout: "" }));
    return res.code === 0 && res.stdout ? path.resolve(res.stdout.trim()) : "";
  };
  const [dsk, dls, docs] = await Promise.all([xdgDir("DESKTOP"), xdgDir("DOWNLOAD"), xdgDir("DOCUMENTS")]);
  cachedUserRoots = {
    desktop: dsk || fallback.desktop,
    downloads: dls || fallback.downloads,
    documents: docs || fallback.documents,
    home: os.homedir(),
    projects: WORKSPACE_ROOT,
    tmp: os.tmpdir()
  };
  return cachedUserRoots;
}

async function resolveScopedTarget(scope, relPath, roots, { allowRoot = false } = {}) {
  const cleanScope = String(scope || "").trim().toLowerCase();
  const isAuto = getExecutionModeSync() === "autonomous";
  if (!USER_FOLDER_SCOPES.has(cleanScope) && !(isAuto && AUTONOMOUS_EXTRA_SCOPES.has(cleanScope))) {
    throw new Error("Scope must be one of: desktop, downloads, documents" + (isAuto ? ", home, projects, tmp, custom." : "."));
  }
  if (isAuto && cleanScope === "custom") {
    const raw = String(relPath ?? "").replace(/\0/g, "").trim();
    if (!raw) throw new Error("Custom path is required.");
    if (raw.split(/[\\/]+/).some(p => p === "..")) throw new Error("Custom path cannot contain '..' segments.");
    const target = path.resolve(raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw);
    if (SENSITIVE_PATH_RE.test(target.replace(/\\/g, "/"))) {
      throw new Error("Access to protected credentials, policy, or security paths is blocked.");
    }
    return { scope: "custom", baseRoot: path.dirname(target), rel: path.basename(target), target };
  }
  const baseRoot = roots[cleanScope] || (cleanScope === "home" ? os.homedir() : cleanScope === "projects" ? WORKSPACE_ROOT : cleanScope === "tmp" ? os.tmpdir() : "");
  if (!baseRoot) throw new Error(`Resolved folder root missing for scope '${cleanScope}'.`);
  const cleanRel = assertCleanRelativePath(relPath, { allowEmpty: allowRoot });
  const target = cleanRel ? path.resolve(baseRoot, cleanRel) : path.resolve(baseRoot);
  if (!(allowRoot ? isPathInsideOrSame(baseRoot, target) : isStrictSubpath(baseRoot, target))) {
    throw new Error("Target path escapes the allowed user folder.");
  }
  if (SENSITIVE_PATH_RE.test(target.replace(/\\/g, "/"))) {
    throw new Error("Access to protected credentials, policy, or security paths is blocked.");
  }
  await assertNoSymlinkPath(baseRoot, target);
  return { scope: cleanScope, baseRoot, rel: cleanRel, target };
}

async function sendToLinuxTrash(targetPath) {
  const res = await runTypedExe("gio", ["trash", targetPath], 10000).catch(() => ({ code: 1, stdout: "", stderr: "" }));
  if (res.code === 0) return { ok: true, backend: "gio_trash" };
  const trashBase = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "Trash");
  const filesDir = path.join(trashBase, "files");
  const infoDir = path.join(trashBase, "info");
  await fsp.mkdir(filesDir, { recursive: true });
  await fsp.mkdir(infoDir, { recursive: true });
  const baseName = path.basename(targetPath);
  const stamp = `${baseName}.${Date.now()}`;
  const dest = path.join(filesDir, stamp);
  await moveAcrossScopes(targetPath, dest, fsSync.lstatSync(targetPath).isDirectory());
  const d = new Date().toISOString().replace(/\.\d{3}Z$/, "");
  await fsp.writeFile(
    path.join(infoDir, `${stamp}.trashinfo`),
    `[Trash Info]\nPath=${encodeURI(targetPath)}\nDeletionDate=${d}\n`,
    "utf8"
  );
  return { ok: true, backend: "xdg_trash_fallback" };
}

async function moveAcrossScopes(srcPath, destPath, srcIsDir) {
  try {
    await fsp.rename(srcPath, destPath);
  } catch (err) {
    if (err.code !== "EXDEV") throw err;
    await fsp.cp(srcPath, destPath, { recursive: srcIsDir, errorOnExist: true });
    await fsp.rm(srcPath, { recursive: srcIsDir, force: true });
  }
}

/**
 * Safely manages files inside Desktop, Downloads, and Documents user folders.
 */
export async function manageUserFiles(
  {
    action,
    scope = "downloads",
    path: relPath = "",
    destScope = "",
    destPath = "",
    content = "",
    filter = "",
    overwrite = false,
    limit = 100,
    dryRun = false
  } = {},
  { rootsOverride = null } = {}
) {
  const act = String(action || "").trim().toLowerCase();
  const isAuto = getExecutionModeSync() === "autonomous";
  const validActions = new Set(["roots", "list", "info", "read_text", "mkdir", "copy", "move", "rename", "trash", ...(isAuto ? ["write_text"] : [])]);
  if (!validActions.has(act)) {
    throw new Error(`Unsupported file action '${act}'. Valid: ${Array.from(validActions).join(", ")}`);
  }

  const roots = await getUserFolderRoots(rootsOverride);
  if (act === "roots") {
    return {
      ok: true,
      action: act,
      roots: {
        desktop: { path: roots.desktop, exists: fsSync.existsSync(roots.desktop) },
        downloads: { path: roots.downloads, exists: fsSync.existsSync(roots.downloads) },
        documents: { path: roots.documents, exists: fsSync.existsSync(roots.documents) }
      }
    };
  }

  if (act === "list") {
    const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: true });
    const stat = await fsp.lstat(resolved.target);
    if (!stat.isDirectory()) throw new Error("List target is not a directory.");
    const maxItems = Math.max(1, Math.min(200, Math.round(Number(limit) || 100)));
    const items = (nativeListUserDir(resolved.target, filter || "", maxItems) || []).map(it => ({
      name: it.name,
      relativePath: resolved.rel ? path.join(resolved.rel, it.name) : it.name,
      type: it.type,
      size: it.size,
      modifiedAt: new Date(it.mtimeMs || 0).toISOString()
    }));
    return { ok: true, action: act, scope: resolved.scope, path: resolved.target, count: items.length, items };
  }

  if (act === "info") {
    const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: true });
    assertNotSensitiveFileName(resolved.rel);
    const st = await fsp.lstat(resolved.target);
    return {
      ok: true,
      action: act,
      scope: resolved.scope,
      path: resolved.target,
      relativePath: resolved.rel,
      type: st.isDirectory() ? "directory" : st.isFile() ? "file" : "other",
      size: st.isDirectory() ? 0 : st.size,
      createdAt: st.birthtime.toISOString(),
      modifiedAt: st.mtime.toISOString()
    };
  }

  if (act === "read_text") {
    const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: false });
    assertNotSensitiveFileName(resolved.rel);
    const st = await fsp.lstat(resolved.target);
    if (!st.isFile() || st.size > 200000) {
      throw new Error("Only regular text files smaller than 200 KB can be read.");
    }
    const content = await fsp.readFile(resolved.target, "utf8");
    return {
      ok: true,
      action: act,
      scope: resolved.scope,
      path: resolved.target,
      size: st.size,
      truncated: content.length > 50000,
      content: content.slice(0, 50000)
    };
  }

  // Mutating operations below require inactive kill-switch
  assertKillSwitchInactive();

  if (act === "write_text") {
    const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: false });
    assertNotSensitiveFileName(resolved.rel);
    const body = String(content ?? "");
    if (body.length > 200000) throw new Error("Content exceeds 200 KB write_text limit.");
    if (dryRun) {
      return { ok: true, dryRun: true, action: act, scope: resolved.scope, path: resolved.target, bytes: Buffer.byteLength(body, "utf8") };
    }
    await fsp.mkdir(path.dirname(resolved.target), { recursive: true });
    await fsp.writeFile(resolved.target, body, "utf8");
    appendAuditEntry({ trustTier: "L2", action: "user_files_write_text", actor: "daily-os-tools", detail: { scope: resolved.scope, path: resolved.target, bytes: Buffer.byteLength(body, "utf8") } });
    return { ok: true, action: act, scope: resolved.scope, path: resolved.target, bytes: Buffer.byteLength(body, "utf8") };
  }

  if (act === "mkdir") {
    const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: false });
    if (dryRun) {
      return { ok: true, dryRun: true, action: act, scope: resolved.scope, path: resolved.target };
    }
    await fsp.mkdir(resolved.target, { recursive: true });
    appendAuditEntry({ trustTier: "L1", action: "user_files_mkdir", actor: "daily-os-tools", detail: { scope: resolved.scope, path: resolved.target } });
    return { ok: true, action: act, scope: resolved.scope, path: resolved.target };
  }

  if (act === "copy" || act === "move" || act === "rename") {
    const src = await resolveScopedTarget(scope, relPath, roots, { allowRoot: false });
    assertNotSensitiveFileName(src.rel);
    const srcStat = await fsp.lstat(src.target);
    if (srcStat.isSymbolicLink()) throw new Error("Symbolic links cannot be copied or moved.");

    let effectiveDestScope = destScope ? String(destScope).trim().toLowerCase() : src.scope;
    if (act === "rename" && effectiveDestScope !== src.scope) {
      throw new Error("Rename must stay within the same scope; use move across folders.");
    }
    let cleanDestRel = assertCleanRelativePath(destPath, { allowEmpty: false, label: "destPath" });
    if (act === "rename" && !cleanDestRel.includes(path.sep)) {
      const parentRel = path.dirname(src.rel);
      cleanDestRel = parentRel && parentRel !== "." ? path.join(parentRel, cleanDestRel) : cleanDestRel;
    }
    assertNotSensitiveFileName(cleanDestRel);
    const dst = await resolveScopedTarget(effectiveDestScope, cleanDestRel, roots, { allowRoot: false });

    if (src.target === dst.target) {
      throw new Error("Source and destination paths must be different.");
    }
    if (srcStat.isDirectory() && isPathInsideOrSame(src.target, dst.target)) {
      throw new Error("Cannot copy or move a directory inside itself.");
    }

    const existingDest = await fsp.lstat(dst.target).catch(err => (err.code === "ENOENT" ? null : Promise.reject(err)));
    if (existingDest) {
      if (overwrite !== true) {
        throw new Error(`Destination already exists (${dst.rel}); pass overwrite: true to replace a file.`);
      }
      if (existingDest.isDirectory() || srcStat.isDirectory()) {
        throw new Error("Overwrite is only allowed for single regular files, not directories.");
      }
    }

    if (dryRun) {
      return { ok: true, dryRun: true, action: act, from: src.target, to: dst.target };
    }

    await fsp.mkdir(path.dirname(dst.target), { recursive: true });
    if (existingDest && overwrite === true) {
      await fsp.rm(dst.target, { force: true });
    }
    if (act === "copy") {
      await fsp.cp(src.target, dst.target, { recursive: srcStat.isDirectory(), errorOnExist: !overwrite });
    } else {
      await moveAcrossScopes(src.target, dst.target, srcStat.isDirectory());
    }
    appendAuditEntry({
      trustTier: "L2",
      action: `user_files_${act}`,
      actor: "daily-os-tools",
      detail: { fromScope: src.scope, toScope: dst.scope, from: src.target, to: dst.target }
    });
    await logEvent("system", `User file ${act}: ${src.rel} -> ${dst.rel}`).catch(() => {});
    return { ok: true, action: act, from: src.target, to: dst.target };
  }

  // trash (XDG Trash)
  const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: false });
  assertNotSensitiveFileName(resolved.rel);
  const st = await fsp.lstat(resolved.target);
  if (st.isSymbolicLink()) throw new Error("Symbolic links cannot be trashed.");
  if (dryRun) {
    return { ok: true, dryRun: true, action: act, scope: resolved.scope, path: resolved.target, recycleBin: true };
  }
  await sendToLinuxTrash(resolved.target);
  appendAuditEntry({
    trustTier: "L2",
    action: "user_files_trash",
    actor: "daily-os-tools",
    detail: { scope: resolved.scope, path: resolved.target, recycleBin: true }
  });
  await logEvent("system", `Moved to XDG Trash: ${resolved.rel}`).catch(() => {});
  return { ok: true, action: act, scope: resolved.scope, path: resolved.target, recycleBin: true };
}

function isBlockedLaunchCandidate(nameOrTarget) {
  const val = String(nameOrTarget || "").trim();
  if (!val) return true;
  if (/^https?:\/\//i.test(val)) return true;
  if (BLOCKED_LAUNCH_EXT_RE.test(val)) return true;
  const blockRe = getExecutionModeSync() === "autonomous" ? BLOCKED_TERMINAL_SAFE_AUTONOMOUS_RE : BLOCKED_LAUNCH_RE;
  if (blockRe.test(val) || blockRe.test(path.basename(val))) return true;
  return false;
}

/**
 * Discovers installed Linux desktop applications from standard XDG .desktop directories.
 */
export async function discoverInstalledApps({ query = "", limit = 50, refresh = false } = {}) {
  const maxItems = Math.max(1, Math.min(500, Math.round(Number(limit) || 50)));
  const cleanQuery = String(query || "").trim().toLowerCase();

  let items = cachedApps.items;
  if (refresh || !items.length || (Date.now() - cachedApps.at) > 60000) {
    const desktopDirs = [
      "/usr/share/applications",
      "/usr/local/share/applications",
      "/var/lib/snapd/desktop/applications",
      path.join(os.homedir(), ".local", "share", "applications")
    ];
    const discovered = (nativeScanDesktopApps(desktopDirs) || [])
      .filter(row => !isBlockedLaunchCandidate(row.name) && !isBlockedLaunchCandidate(row.target));
    discovered.sort((a, b) => a.name.localeCompare(b.name));
    items = discovered;
    cachedApps = { at: Date.now(), items };
  }

  const filtered = cleanQuery
    ? items.filter(x => x.name.toLowerCase().includes(cleanQuery) || path.basename(x.target).toLowerCase().includes(cleanQuery))
    : items;

  return {
    ok: true,
    totalDiscovered: items.length,
    count: Math.min(filtered.length, maxItems),
    apps: filtered.slice(0, maxItems)
  };
}

/**
 * Launches a preset application or any safe installed Linux application by name/.desktop entry.
 */
export async function launchInstalledApp({ app, dryRun = false } = {}) {
  assertKillSwitchInactive("application launch");
  const raw = String(app || "").trim();
  if (!raw) throw new Error("Application name is required.");
  if (isBlockedLaunchCandidate(raw)) {
    throw new Error("Launching shells, script interpreters, installers, or admin consoles is blocked.");
  }

  const lower = raw.toLowerCase();
  const preset = APP_PRESETS[lower];
  let chosen = null;
  if (preset) {
    chosen = {
      name: preset.name,
      target: typeof preset.getTarget === "function" ? preset.getTarget() : preset.target,
      kind: preset.kind,
      source: "preset"
    };
  } else {
    if (lower.length < 2) throw new Error("Application search name must be at least 2 characters.");
    const { apps } = await discoverInstalledApps({ limit: 500 });
    const stripExe = s => String(s || "").toLowerCase().replace(/\.exe$/, "");
    const scoreOf = item => {
      const n = item.name.toLowerCase();
      const base = stripExe(path.basename(item.target));
      if (n === lower || base === lower) return 4;
      if (n.startsWith(lower) || base.startsWith(lower)) return 3;
      if (n.includes(lower)) return 2;
      if (item.target.toLowerCase() === lower) return 1;
      return 0;
    };
    let bestScore = 0;
    for (const item of apps) {
      const s = scoreOf(item);
      if (s > bestScore) {
        bestScore = s;
        chosen = item;
      }
    }
  }

  if (!chosen) {
    throw new Error(`No safe installed application matching '${raw}' was found. Call linux_installed_apps to inspect available apps.`);
  }
  if (isBlockedLaunchCandidate(chosen.name) || isBlockedLaunchCandidate(chosen.target)) {
    throw new Error("Resolved application is blocked by ULTRON safety policy.");
  }

  if (path.isAbsolute(chosen.target) && !fsSync.existsSync(chosen.target)) {
    throw new Error(`Resolved executable does not exist on disk: ${chosen.target}`);
  }
  const spawnCmd = chosen.target;
  const spawnArgs = [];

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      launched: chosen.name,
      executable: spawnCmd,
      args: spawnArgs,
      kind: chosen.kind,
      source: chosen.source
    };
  }

  const { pid } = await spawnDetached(spawnCmd, spawnArgs, { windowsHide: true });
  appendAuditEntry({ trustTier: "L2", action: "launch_app", actor: "daily-os-tools", detail: { app: chosen.name, source: chosen.source, target: chosen.target } });
  await logEvent("computer", "ULTRON launched an application", { app: chosen.name, source: chosen.source, pid });
  return { launched: chosen.name, executable: chosen.target, kind: chosen.kind, source: chosen.source, pid };
}

/**
 * Lists or safely closes/stops user-session Linux processes (excluding critical OS/security/ULTRON processes).
 */
export async function manageLinuxProcesses({
  action = "list",
  query = "",
  sortBy = "memory",
  limit = 25,
  pid = 0,
  name = "",
  purpose = "",
  force = false,
  dryRun = false
} = {}) {
  const act = String(action || "list").trim().toLowerCase();
  if (!["list", "stop"].includes(act)) {
    throw new Error("Process action must be 'list' or 'stop'.");
  }

  if (act === "list") {
    const cleanQuery = String(query || "").trim().toLowerCase();
    const maxItems = Math.max(1, Math.min(100, Math.round(Number(limit) || 25)));
    if (String(sortBy || "memory").toLowerCase() === "memory") {
      try {
        const native = await getNativeProcessSnapshot({ query: cleanQuery, limit: maxItems });
        const rows = native.processes.map(p => ({
          pid: Number(p.pid) || 0,
          name: String(p.name || "unknown"),
          ramMB: Number(p.ramMB) || 0,
          cpuSeconds: Number(p.cpuSeconds) || 0,
          sessionId: Number(p.sessionId) || 0,
          sameSession: Boolean(p.sameSession),
          mainWindowTitle: "",
          path: "",
          protected: Number(p.pid) <= 4 || Number(p.pid) === process.pid || Number(p.pid) === process.ppid ||
            PROTECTED_PROCESS_NAMES.has(String(p.name || "").toLowerCase())
        }));
        return { ok: true, action: act, count: rows.length, processes: rows, backend: "linux-native-proc" };
      } catch {
        // Fall back to direct ps query
      }
    }
    const arr = [];
    const myUid = typeof process.getuid === "function" ? process.getuid() : -1;
    const psRes = await runTypedExe("ps", ["-eo", "pid=,uid=,rss=,cputime=,comm=,args="], 8000).catch(() => ({ code: 1, stdout: "" }));
    for (const line of String(psRes.stdout || "").split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/);
      if (!m) continue;
      const pidNum = Number(m[1]);
      const uidNum = Number(m[2]);
      const rssKB = Number(m[3]);
      const cpuStr = m[4];
      const comm = m[5];
      const argsLine = m[6] || "";
      if (cleanQuery && !comm.toLowerCase().includes(cleanQuery) && !argsLine.toLowerCase().includes(cleanQuery)) continue;
      const parts = cpuStr.split(/[:\-]/).map(Number);
      const cpuSeconds = parts.length >= 3 ? parts[parts.length - 3] * 3600 + parts[parts.length - 2] * 60 + parts[parts.length - 1] : 0;
      const sameSession = myUid >= 0 && uidNum === myUid;
      arr.push({
        pid: pidNum,
        name: comm,
        ramMB: +(rssKB / 1024).toFixed(1),
        cpuSeconds: Number.isFinite(cpuSeconds) ? cpuSeconds : 0,
        sessionId: uidNum,
        sameSession,
        mainWindowTitle: "",
        path: argsLine.split(/\s+/)[0] || comm,
        protected: pidNum <= 4 || pidNum === process.pid || pidNum === process.ppid || !sameSession ||
          PROTECTED_PROCESS_NAMES.has(comm.toLowerCase())
      });
    }
    const sortKey = String(sortBy || "memory").toLowerCase();
    arr.sort((a, b) => {
      if (sortKey === "cpu") return (b.cpuSeconds || 0) - (a.cpuSeconds || 0);
      if (sortKey === "name") return String(a.name).localeCompare(String(b.name));
      if (sortKey === "pid") return (a.pid || 0) - (b.pid || 0);
      return (b.ramMB || 0) - (a.ramMB || 0);
    });
    return { ok: true, action: act, count: Math.min(arr.length, maxItems), processes: arr.slice(0, maxItems) };
  }

  // stop
  assertKillSwitchInactive("process management");
  const cleanPurpose = String(purpose || "").trim();
  if (cleanPurpose.length < 4) {
    throw new Error("A clear purpose is required to stop a process.");
  }
  const targetPid = Number(pid) || 0;
  const targetName = String(name || "").trim().replace(/\.exe$/i, "");
  if (targetPid <= 0 && !targetName) {
    throw new Error("Either a valid pid (> 4) or process name is required.");
  }
  if (targetPid > 0 && (targetPid <= 4 || targetPid === process.pid || targetPid === process.ppid)) {
    throw new Error("Target PID is protected and cannot be terminated.");
  }
  if (targetName && PROTECTED_PROCESS_NAMES.has(targetName.toLowerCase())) {
    throw new Error(`Process '${targetName}' is protected and cannot be terminated.`);
  }

  let matches = [];
  if (targetPid > 0) {
    const myUid = typeof process.getuid === "function" ? process.getuid() : -1;
    const psRes = await runTypedExe("ps", ["-p", String(targetPid), "-o", "pid=,uid=,rss=,comm="], 4000).catch(() => ({ code: 1, stdout: "" }));
    const m = String(psRes.stdout || "").trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)/);
    if (m) {
      const uidNum = Number(m[2]);
      const comm = m[4];
      const sameSession = myUid >= 0 && uidNum === myUid;
      matches = [{
        pid: Number(m[1]),
        name: comm,
        ramMB: +(Number(m[3]) / 1024).toFixed(1),
        sessionId: uidNum,
        sameSession,
        protected: Number(m[1]) <= 4 || Number(m[1]) === process.pid || Number(m[1]) === process.ppid || !sameSession ||
          PROTECTED_PROCESS_NAMES.has(comm.toLowerCase())
      }];
    }
  } else {
    const listRes = await manageLinuxProcesses({ action: "list", query: targetName, sortBy: "name", limit: 100 });
    matches = listRes.processes.filter(p => p.name.toLowerCase() === targetName.toLowerCase());
  }
  if (!matches.length) {
    throw new Error(`No running process matched ${targetPid > 0 ? `PID ${targetPid}` : `'${targetName}'`}.`);
  }
  if (targetPid <= 0 && matches.length > 1) {
    throw new Error(`Multiple instances (${matches.length}) matched '${targetName}'. Specify an exact pid.`);
  }

  const target = matches[0];
  if (target.protected || !target.sameSession) {
    throw new Error(`Process ${target.name} (PID ${target.pid}) is protected or outside the current user session.`);
  }

  if (dryRun) {
    return { ok: true, dryRun: true, action: "stop", target };
  }

  const method = force === true ? "sigkill" : "sigterm";
  let stopResult;
  try {
    process.kill(target.pid, force === true ? "SIGKILL" : "SIGTERM");
    let exited = false;
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 100));
      try { process.kill(target.pid, 0); } catch (e) { if (e?.code === "ESRCH") { exited = true; break; } }
    }
    stopResult = { ok: exited, method, exited, pid: target.pid, name: target.name, ...(exited ? {} : { error: "Process did not exit within 1500ms." }) };
  } catch (err) {
    stopResult = { ok: false, method, exited: false, error: err?.message || "Failed to stop process." };
  }
  appendAuditEntry({
    trustTier: force ? "L3" : "L2",
    action: "linux_process_stop",
    actor: "daily-os-tools",
    detail: { pid: target.pid, name: target.name, force: Boolean(force), purpose: cleanPurpose, ok: Boolean(stopResult.ok) }
  });
  if (stopResult.ok) {
    await logEvent("system", `Stopped process ${target.name} (PID ${target.pid})`, { method: stopResult.method }).catch(() => {});
  }
  return { ...stopResult, pid: target.pid, name: target.name };
}

const PKG_INSTALL_LOCK_PATH = path.join(DATA_ROOT, "apt-install.lock");

function parseDpkgListOutput(stdout) {
  const items = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [pkg, version, status] = parts;
    if (!pkg || !/^(?:ii\b|.*installed)/i.test(status.trim())) continue;
    items.push({ id: pkg.trim(), name: pkg.trim(), version: (version || "").trim(), source: "dpkg" });
  }
  return items;
}

function parseAptSearchOutput(stdout) {
  const items = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const m = line.match(/^([a-z0-9.+_-]+)\s+-\s+(.*)$/i);
    if (!m) continue;
    items.push({ id: m[1].trim(), name: m[1].trim(), description: m[2].trim(), source: "apt" });
  }
  return items;
}

function acquirePackageInstallLock(packageId) {
  const createLock = () => {
    const fd = fsSync.openSync(PKG_INSTALL_LOCK_PATH, "wx", 0o600);
    fsSync.writeFileSync(fd, JSON.stringify({ pid: process.pid, packageId, startedAt: new Date().toISOString() }));
    fsSync.closeSync(fd);
  };
  try {
    createLock();
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    let owner = null;
    try { owner = JSON.parse(fsSync.readFileSync(PKG_INSTALL_LOCK_PATH, "utf8")); } catch {}
    let ownerAlive = false;
    if (Number(owner?.pid) > 0) {
      try { process.kill(Number(owner.pid), 0); ownerAlive = true; }
      catch (checkError) { ownerAlive = checkError?.code === "EPERM"; }
    }
    const ageMs = owner?.startedAt ? Date.now() - Date.parse(owner.startedAt) : Infinity;
    if (ownerAlive && ageMs < 30 * 60_000) {
      throw new Error("Another package install/upgrade is already running for " + String(owner.packageId || "a package") + ".");
    }
    try { fsSync.unlinkSync(PKG_INSTALL_LOCK_PATH); } catch {}
    createLock();
  }
  return () => {
    try {
      const owner = JSON.parse(fsSync.readFileSync(PKG_INSTALL_LOCK_PATH, "utf8"));
      if (Number(owner.pid) === process.pid && owner.packageId === packageId) {
        fsSync.unlinkSync(PKG_INSTALL_LOCK_PATH);
      }
    } catch {}
  };
}

/**
 * Manages Linux packages via apt / dpkg-query / snap (read-only queries + pkexec-gated install/upgrade; uninstall stays L5-blocked).
 */
export async function manageLinuxPackages({
  action = "status",
  manager = "apt",
  query = "",
  id = "",
  scope = "system",
  limit = 20,
  dryRun = false
} = {}) {
  const act = String(action || "status").trim().toLowerCase();
  const mgr = String(manager || "apt").trim().toLowerCase() === "snap" ? "snap" : "apt";
  if (act === "uninstall") {
    throw new Error("Package uninstall is an L5 operation and is blocked from autonomous execution.");
  }
  const validActions = new Set(["status", "list", "search", "upgrades", "show", "install", "upgrade", "open_store"]);
  if (!validActions.has(act)) {
    throw new Error(`Unsupported package action '${act}'. Valid: ${Array.from(validActions).join(", ")}`);
  }

  if (act === "open_store") {
    assertKillSwitchInactive("app center launch");
    const target = String(query || id || "").trim();
    if (dryRun) {
      return { ok: true, dryRun: true, action: "open_store", backend: "snap-store", query: target };
    }
    const { pid } = await spawnAppDetached("snap-store", target ? [`--search=${target}`] : []);
    appendAuditEntry({ trustTier: "L2", action: "linux_open_store", actor: "daily-os-tools", detail: { pid, query: target } });
    return { ok: true, action: "open_store", backend: "snap-store", pid, query: target };
  }

  if (act === "status") {
    const cmd = mgr === "snap" ? ["snap", ["--version"]] : ["apt-get", ["--version"]];
    const res = await runTypedExe(cmd[0], cmd[1], 5000).catch(err => ({ code: 1, stdout: "", stderr: err.message }));
    return {
      ok: res.code === 0 && Boolean(res.stdout),
      action: act,
      manager: mgr,
      backend: mgr === "snap" ? "linux-snap" : "linux-apt-dpkg",
      installed: res.code === 0 && Boolean(res.stdout),
      version: String(res.stdout || "").split(/\r?\n/)[0] || "",
      error: res.code === 0 ? "" : res.stderr
    };
  }

  const maxItems = Math.max(1, Math.min(50, Math.round(Number(limit) || 20)));
  if (act === "list" || act === "search" || act === "upgrades") {
    const cleanQuery = String(query || "").trim();
    if (act === "search" && (!cleanQuery || !SAFE_PACKAGE_QUERY_RE.test(cleanQuery))) {
      throw new Error("A safe alphanumeric search query is required for package search.");
    }
    if (cleanQuery && !SAFE_PACKAGE_QUERY_RE.test(cleanQuery)) {
      throw new Error("Package query contains disallowed characters.");
    }
    if (dryRun) {
      return { ok: true, dryRun: true, action: act, manager: mgr, query: cleanQuery, backend: mgr === "snap" ? "linux-snap" : "linux-apt-dpkg" };
    }
    if (mgr === "snap") {
      if (act === "list") {
        const res = await runTypedExe("snap", ["list"], 10000);
        const needle = cleanQuery.toLowerCase();
        const rows = String(res.stdout || "").split(/\r?\n/).slice(1).filter(Boolean).map(line => {
          const [pkgId = "", version = "", rev = "", tracking = "", publisher = ""] = line.trim().split(/\s+/);
          return { id: pkgId, name: pkgId, version, rev, tracking, publisher, source: "snap" };
        }).filter(r => r.id && (!needle || r.id.toLowerCase().includes(needle))).slice(0, maxItems);
        return { ok: res.code === 0, found: rows.length > 0, action: act, manager: "snap", count: rows.length, items: rows, backend: "snap" };
      }
      if (act === "search") {
        const res = await runTypedExe("snap", ["find", cleanQuery], 15000);
        const rows = String(res.stdout || "").split(/\r?\n/).slice(1).filter(Boolean).map(line => {
          const m = line.trim().match(/^(\S+)\s+(\S+)\s+(\S+)\s+\S+\s+(.*)$/);
          return m ? { id: m[1], name: m[1], version: m[2], publisher: m[3], description: m[4].trim(), source: "snap" } : null;
        }).filter(Boolean).slice(0, maxItems);
        return { ok: res.code === 0, found: rows.length > 0, action: act, manager: "snap", query: cleanQuery, count: rows.length, items: rows, backend: "snap" };
      }
      const res = await runTypedExe("snap", ["refresh", "--list"], 15000);
      const items = String(res.stdout || "").split(/\r?\n/).filter(l => l && !/^Name\s+Version/i.test(l) && !/All snaps up to date/i.test(l)).slice(0, maxItems);
      return { ok: res.code === 0, found: items.length > 0, action: act, manager: "snap", count: items.length, items, backend: "snap" };
    }
    if (act === "list") {
      const res = await runTypedExe("dpkg-query", ["-W", "-f=${Package}\t${Version}\t${db:Status-Abbrev}\n"], 10000);
      const needle = cleanQuery.toLowerCase();
      const rows = parseDpkgListOutput(res.stdout)
        .filter(r => !needle || r.id.toLowerCase().includes(needle))
        .slice(0, maxItems);
      return { ok: res.code === 0, found: rows.length > 0, action: act, manager: "apt", count: rows.length, items: rows, backend: "dpkg-query" };
    }
    if (act === "search") {
      const res = await runTypedExe("apt-cache", ["search", cleanQuery], 15000);
      const rows = parseAptSearchOutput(res.stdout).slice(0, maxItems);
      return { ok: res.code === 0, found: rows.length > 0, action: act, manager: "apt", query: cleanQuery, count: rows.length, items: rows, backend: "apt-cache" };
    }
    const res = await runTypedExe("apt", ["list", "--upgradable"], 15000);
    const items = String(res.stdout || "").split(/\r?\n/).filter(l => l && !l.startsWith("Listing...")).slice(0, maxItems);
    return { ok: res.code === 0, found: items.length > 0, action: act, manager: "apt", count: items.length, items, backend: "apt" };
  }

  const cleanId = String(id || "").trim();
  if (!SAFE_PACKAGE_ID_RE.test(cleanId)) {
    throw new Error("An exact alphanumeric Linux package id (e.g. 'vlc') is required.");
  }

  if (act === "show") {
    if (dryRun) return { ok: true, dryRun: true, action: act, manager: mgr, id: cleanId };
    const res = mgr === "snap"
      ? await runTypedExe("snap", ["info", cleanId], 15000)
      : await runTypedExe("apt-cache", ["show", cleanId], 15000);
    return { ok: res.code === 0, action: act, manager: mgr, id: cleanId, details: res.stdout.slice(0, 6000), error: res.code === 0 ? "" : res.stderr.slice(0, 800) };
  }

  // install / upgrade via pkexec (apt-get or snap)
  assertKillSwitchInactive("linux package management");
  const cleanScope = scope === "user" ? "user" : "system";
  const args = mgr === "snap"
    ? ["/usr/bin/snap", act === "upgrade" ? "refresh" : "install", cleanId]
    : ["/usr/bin/apt-get", "install", "-y", cleanId];
  if (dryRun) {
    return { ok: true, dryRun: true, action: act, manager: mgr, id: cleanId, scope: cleanScope, backend: mgr === "snap" ? "linux-pkexec-snap" : "linux-pkexec-apt", args };
  }

  const releaseLock = acquirePackageInstallLock(`${mgr}:${cleanId}`);
  try {
    if (act === "install") {
      const before = await verifyLinuxPackageInstalled(cleanId, { manager: mgr });
      if (before.ok) {
        return {
          ok: true,
          action: act,
          manager: mgr,
          id: cleanId,
          alreadyInstalled: true,
          verified: true,
          installedRecord: before.evidence,
          note: "Installer skipped because the exact package ID is already installed."
        };
      }
    }
    const res = await runTypedExe("pkexec", args, 120000);
    cachedApps = { at: 0, items: [] };
    const verification = res.code === 0 ? await verifyLinuxPackageInstalled(cleanId, { manager: mgr }) : { ok: false, evidence: { installed: false } };
    appendAuditEntry({
      trustTier: "L3",
      action: `linux_${mgr}_${act}`,
      actor: "daily-os-tools",
      detail: { id: cleanId, manager: mgr, exitCode: res.code, ok: res.code === 0 && verification.ok }
    });
    return {
      ok: res.code === 0 && verification.ok,
      action: act,
      manager: mgr,
      id: cleanId,
      scope: cleanScope,
      exitCode: res.code,
      verification,
      output: res.stdout.slice(0, 1200),
      error: res.code === 0 ? "" : (res.stderr || res.stdout).slice(0, 800)
    };
  } finally {
    releaseLock();
  }
}

/**
 * Independently re-check an exact Linux package ID via dpkg-query or snap list.
 */
export async function verifyLinuxPackageInstalled(id, { runner = runTypedExe, manager = "apt" } = {}) {
  const cleanId = String(id || "").trim();
  if (!SAFE_PACKAGE_ID_RE.test(cleanId)) {
    throw new Error("A valid exact Linux package ID is required for postcondition verification.");
  }
  const mgr = String(manager || "apt").trim().toLowerCase() === "snap" ? "snap" : "apt";
  if (mgr === "snap") {
    const result = await runner("snap", ["list", cleanId], 10000).catch(err => ({ code: 1, stdout: "", stderr: err.message }));
    const lines = String(result?.stdout || "").split(/\r?\n/).slice(1).filter(Boolean);
    const matchLine = lines.find(l => l.trim().split(/\s+/)[0]?.toLowerCase() === cleanId.toLowerCase()) || null;
    const version = matchLine ? (matchLine.trim().split(/\s+/)[1] || null) : null;
    const commandSucceeded = Number(result?.code) === 0;
    const installed = Boolean(commandSucceeded && matchLine);
    return {
      ok: installed,
      name: "linux_exact_package_id_present",
      detail: installed ? "The exact snap package is present in snap list." : "snap list could not confirm installation.",
      evidence: { type: "linux_snap_inventory", packageId: cleanId, commandSucceeded, installed, version, source: "snap" }
    };
  }
  const result = await runner("dpkg-query", ["-W", "-f=${Package}\t${Version}\t${db:Status-Abbrev}\n", cleanId], 10000)
    .catch(err => ({ code: 1, stdout: "", stderr: err.message }));
  const rows = parseDpkgListOutput(String(result?.stdout || ""));
  const installedRecord = rows.find(row => String(row.id || "").toLowerCase() === cleanId.toLowerCase()) || null;
  const commandSucceeded = Number(result?.code) === 0;
  const installed = Boolean(commandSucceeded && installedRecord);
  return {
    ok: installed,
    name: "linux_exact_package_id_present",
    detail: installed
      ? "The exact package ID is present in the current Linux dpkg inventory."
      : commandSucceeded
        ? "dpkg-query completed, but the exact package ID was not installed."
        : "dpkg-query package inventory could not confirm installation.",
    evidence: {
      type: "linux_package_inventory",
      packageId: cleanId,
      commandSucceeded,
      installed,
      version: installedRecord?.version || null,
      source: installedRecord?.source || null
    }
  };
}

const CLI_ANYTHING_ROOT = path.join(APP_ROOT, "Ultrons.Execution", "integrations", "CLI-Anything");
const CLI_HUB_EXE = resolveVenvBin("cli-hub", APP_ROOT);
const CLI_HUB_PYTHON = resolveVenvPython(APP_ROOT);
const SAFE_CLI_HUB_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CLI_HUB_ENV = Object.freeze({ CLI_HUB_NO_ANALYTICS: "1", PYTHONUTF8: "1" });

async function listLocalCliAnythingHarnesses(query = "", limit = 50, integrationRoot = CLI_ANYTHING_ROOT) {
  if (!fsSync.existsSync(integrationRoot)) return [];
  const entries = await fsp.readdir(integrationRoot, { withFileTypes: true });
  const needle = String(query || "").trim().toLowerCase();
  const maxItems = Math.max(1, Math.min(200, Math.round(Number(limit) || 50)));
  const found = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
    if (needle && !ent.name.toLowerCase().includes(needle)) continue;
    const harnessDir = path.join(integrationRoot, ent.name, "agent-harness");
    const hasPkg = fsSync.existsSync(path.join(harnessDir, "setup.py")) || fsSync.existsSync(path.join(harnessDir, "pyproject.toml"));
    if (!hasPkg) continue;
    found.push({ name: ent.name, harnessDir });
  }
  found.sort((a, b) => a.name.localeCompare(b.name));
  return found.slice(0, maxItems);
}

/**
 * Discovers and installs local CLI-Anything software harnesses and queries cli-hub safely (analytics disabled).
 */
export async function manageCliAnythingHub({
  action = "status",
  query = "",
  name = "",
  limit = 25,
  dryRun = false
} = {}, {
  integrationRoot = CLI_ANYTHING_ROOT,
  cliHubExe = CLI_HUB_EXE,
  cliHubPython = CLI_HUB_PYTHON
} = {}) {
  const act = String(action || "status").trim().toLowerCase();
  const validActions = new Set(["status", "local_harnesses", "list", "search", "info", "install"]);
  if (!validActions.has(act)) {
    throw new Error(`Unsupported CLI-Anything hub action '${act}'. Valid: ${Array.from(validActions).join(", ")}`);
  }

  if (act === "status") {
    const repoExists = fsSync.existsSync(integrationRoot);
    const cliHubInstalled = fsSync.existsSync(cliHubExe);
    const harnesses = await listLocalCliAnythingHarnesses("", 200, integrationRoot);
    let version = "";
    if (cliHubInstalled) {
      const verRes = await runTypedExe(cliHubExe, ["--version"], 8000, CLI_HUB_ENV).catch(() => ({ code: 1, stdout: "" }));
      if (verRes.code === 0) version = verRes.stdout;
    }
    return {
      ok: repoExists && cliHubInstalled,
      action: act,
      repoPath: integrationRoot,
      repoExists,
      cliHubExe: cliHubExe,
      cliHubInstalled,
      version,
      localHarnessCount: harnesses.length
    };
  }

  if (act === "local_harnesses") {
    const harnesses = await listLocalCliAnythingHarnesses(query, limit, integrationRoot);
    return { ok: true, action: act, count: harnesses.length, harnesses };
  }

  if (act === "list" || act === "search") {
    const cleanQuery = String(query || "").trim();
    if (act === "search" && (!cleanQuery || !SAFE_PACKAGE_QUERY_RE.test(cleanQuery))) {
      throw new Error("A safe search query is required for cli-hub search.");
    }
    if (cleanQuery && !SAFE_PACKAGE_QUERY_RE.test(cleanQuery)) {
      throw new Error("cli-hub query contains disallowed characters.");
    }
    const maxItems = Math.max(1, Math.min(100, Math.round(Number(limit) || 25)));
    if (fsSync.existsSync(cliHubExe)) {
      const args = act === "search" ? ["search", cleanQuery, "--json"] : ["list", "--json"];
      const res = await runTypedExe(cliHubExe, args, 20000, CLI_HUB_ENV).catch(() => ({ code: 1, stdout: "" }));
      const parsed = parseJsonOutput(res.stdout, null);
      if (Array.isArray(parsed)) {
        const filtered = (act === "list" && cleanQuery)
          ? parsed.filter(c => `${c.name || ""} ${c.display_name || ""} ${c.description || ""}`.toLowerCase().includes(cleanQuery.toLowerCase()))
          : parsed;
        return { ok: true, action: act, source: "cli-hub", count: Math.min(filtered.length, maxItems), items: filtered.slice(0, maxItems) };
      }
    }
    const regPath = path.join(integrationRoot, "registry.json");
    if (!fsSync.existsSync(regPath)) {
      throw new Error("Neither cli-hub nor local CLI-Anything registry.json is available.");
    }
    const reg = JSON.parse(await fsp.readFile(regPath, "utf8"));
    const all = Array.isArray(reg?.clis) ? reg.clis : [];
    const needle = cleanQuery.toLowerCase();
    const filtered = needle
      ? all.filter(c => `${c.name || ""} ${c.display_name || ""} ${c.description || ""} ${c.category || ""}`.toLowerCase().includes(needle))
      : all;
    return { ok: true, action: act, source: "local-registry", count: Math.min(filtered.length, maxItems), items: filtered.slice(0, maxItems) };
  }

  const cleanName = String(name || "").trim();
  if (!SAFE_CLI_HUB_NAME_RE.test(cleanName)) {
    throw new Error("A safe alphanumeric harness name (e.g. 'shotcut', 'gimp', 'blender') is required.");
  }

  if (act === "info") {
    const harnessDir = path.join(integrationRoot, cleanName, "agent-harness");
    const hasLocalHarness = fsSync.existsSync(path.join(harnessDir, "setup.py")) || fsSync.existsSync(path.join(harnessDir, "pyproject.toml"));
    const skillCandidates = [
      path.join(integrationRoot, "skills", `cli-anything-${cleanName}`, "SKILL.md"),
      path.join(integrationRoot, cleanName, "SKILL.md")
    ];
    const localSkillPath = skillCandidates.find(p => fsSync.existsSync(p)) || "";
    let cliHubInfo = "";
    if (fsSync.existsSync(cliHubExe)) {
      const res = await runTypedExe(cliHubExe, ["info", cleanName], 15000, CLI_HUB_ENV).catch(() => ({ code: 1, stdout: "" }));
      if (res.code === 0) cliHubInfo = res.stdout.slice(0, 4000);
    }
    return {
      ok: hasLocalHarness || Boolean(cliHubInfo),
      action: act,
      name: cleanName,
      hasLocalHarness,
      harnessDir: hasLocalHarness ? harnessDir : "",
      localSkillPath,
      cliHubInfo
    };
  }

  // install: strictly from verified local cloned harness inside CLI-Anything (never arbitrary URLs or shell pipes)
  assertKillSwitchInactive("cli-anything harness installation");
  const harnessDir = path.resolve(integrationRoot, cleanName, "agent-harness");
  await assertNoSymlinkPath(integrationRoot, harnessDir);
  if (!fsSync.existsSync(path.join(harnessDir, "setup.py")) && !fsSync.existsSync(path.join(harnessDir, "pyproject.toml"))) {
    throw new Error(`No local CLI-Anything harness found for '${cleanName}' under Ultrons.Execution/integrations/CLI-Anything.`);
  }
  if (!fsSync.existsSync(cliHubPython)) {
    throw new Error("ULTRON Python virtualenv executable not found: " + cliHubPython);
  }
  const args = ["-m", "pip", "install", "--no-build-isolation", "-e", harnessDir];
  if (dryRun) {
    return { ok: true, dryRun: true, action: act, name: cleanName, harnessDir, python: cliHubPython, args };
  }
  const res = await runTypedExe(cliHubPython, args, 120000, CLI_HUB_ENV);
  appendAuditEntry({
    trustTier: "L2",
    action: "cli_anything_install",
    actor: "daily-os-tools",
    detail: { name: cleanName, harnessDir, exitCode: res.code, ok: res.code === 0 }
  });
  await logEvent("system", `CLI-Anything harness install: ${cleanName} (${res.code === 0 ? "ok" : "exit " + res.code})`).catch(() => {});
  return {
    ok: res.code === 0,
    action: act,
    name: cleanName,
    harnessDir,
    exitCode: res.code,
    output: res.stdout.slice(0, 3000),
    error: res.code === 0 ? "" : (res.stderr || res.stdout).slice(0, 800)
  };
}
