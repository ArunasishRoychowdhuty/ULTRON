import { spawn } from "node:child_process";
import { getNativeProcessSnapshot, runNativeAgentCommand } from "../ultron-desktop/native-client.mjs";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, assertNoSymlinkPath, logEvent, readJson } from "../ultron-memory/store.mjs";
import { unloadOllamaModels } from "../ultron-model-router/providers.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";
import { findNotepadPlusPlusExe } from "../ultron-app-adapters/adapters.mjs";
import {
  assertKillSwitchInactive,
  parseJsonOutput,
  runTypedExe,
  runTypedPsWithEnv
} from "./windows-manager.mjs";

const USER_FOLDER_SCOPES = new Set(["desktop", "downloads", "documents"]);
const SENSITIVE_FILE_NAME_RE = /(?:^\.env(?:\.|$)|id_rsa|id_ed25519|\.(?:pem|pfx|p12|key|dpapi|secret)$)/i;
const BLOCKED_LAUNCH_RE = /(?:^|[\s\\/_-])(?:cmd|command\s*prompt|powershell|pwsh|wscript|cscript|mshta|regedit|registry\s*editor|taskmgr|task\s*manager|mmc|control(?:\s*panel)?|diskpart|bcdedit|msiexec|runas|schtasks|wmic|rundll32|regsvr32|certutil|bitsadmin|bash|wsl|uninstall|uninst)\b|\bsc\.exe\b/i;
const BLOCKED_LAUNCH_EXT_RE = /\.(?:bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msc|cpl|msi|url|html?)$/i;
const SAFE_AUMID_RE = /^[A-Za-z0-9_.!{}\-]+$/;
const SAFE_WINGET_QUERY_RE = /^[A-Za-z0-9._+\- ]{1,100}$/;
const SAFE_WINGET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._+\-]{1,120}$/;

const PROTECTED_PROCESS_NAMES = new Set([
  "system",
  "idle",
  "registry",
  "smss",
  "csrss",
  "wininit",
  "services",
  "lsass",
  "lsm",
  "svchost",
  "winlogon",
  "dwm",
  "fontdrvhost",
  "sihost",
  "ctfmon",
  "audiodg",
  "conhost",
  "explorer",
  "shellexperiencehost",
  "startmenuexperiencehost",
  "searchindexer",
  "securityhealthservice",
  "securityhealthsystray",
  "msmpeng",
  "nissrv",
  "ultron_privileged_broker",
  "ultron_win_agent"
]);

const APP_PRESETS = Object.freeze({
  notepad: { name: "Windows Notepad", target: "notepad.exe", kind: "exe" },
  "notepad++": { name: "Notepad++", getTarget: () => findNotepadPlusPlusExe() || "notepad++.exe", kind: "exe" },
  calculator: { name: "Calculator", target: "calc.exe", kind: "exe" },
  calc: { name: "Calculator", target: "calc.exe", kind: "exe" },
  explorer: { name: "File Explorer", target: "explorer.exe", kind: "exe" },
  edge: { name: "Microsoft Edge", target: "msedge.exe", kind: "exe" },
  chrome: { name: "Google Chrome", target: "chrome.exe", kind: "exe" },
  vscode: { name: "Visual Studio Code", target: "code.exe", kind: "exe" },
  paint: { name: "Paint", target: "mspaint.exe", kind: "exe" },
  mspaint: { name: "Paint", target: "mspaint.exe", kind: "exe" },
  snippingtool: { name: "Snipping Tool", target: "SnippingTool.exe", kind: "exe" },
  store: { name: "Microsoft Store", target: "Microsoft.WindowsStore_8wekyb3d8bbwe!App", kind: "aumid" },
  "microsoft store": { name: "Microsoft Store", target: "Microsoft.WindowsStore_8wekyb3d8bbwe!App", kind: "aumid" }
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
    throw new Error("Access to key, certificate, DPAPI, or .env secret files is blocked.");
  }
}

/**
 * Resolves Windows Desktop, Downloads, and Documents paths (honoring Known Folder redirection).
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
  if (process.platform !== "win32") {
    cachedUserRoots = fallback;
    return cachedUserRoots;
  }
  const ps = await runTypedPsWithEnv(
    "$dlKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'; " +
    "$dlRaw = (Get-ItemProperty $dlKey -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'; " +
    "$dl = if ($dlRaw) { [Environment]::ExpandEnvironmentVariables([string]$dlRaw) } else { Join-Path $env:USERPROFILE 'Downloads' }; " +
    "@{desktop=[Environment]::GetFolderPath('Desktop'); downloads=$dl; documents=[Environment]::GetFolderPath('MyDocuments')} | ConvertTo-Json -Compress",
    {},
    6000
  ).catch(() => ({ stdout: "" }));
  const parsed = parseJsonOutput(ps.stdout, {});
  cachedUserRoots = {
    desktop: path.resolve(parsed.desktop || fallback.desktop),
    downloads: path.resolve(parsed.downloads || fallback.downloads),
    documents: path.resolve(parsed.documents || fallback.documents)
  };
  return cachedUserRoots;
}

async function resolveScopedTarget(scope, relPath, roots, { allowRoot = false } = {}) {
  const cleanScope = String(scope || "").trim().toLowerCase();
  if (!USER_FOLDER_SCOPES.has(cleanScope)) {
    throw new Error("Scope must be one of: desktop, downloads, documents.");
  }
  const baseRoot = roots[cleanScope];
  if (!baseRoot) throw new Error(`Resolved folder root missing for scope '${cleanScope}'.`);
  const cleanRel = assertCleanRelativePath(relPath, { allowEmpty: allowRoot });
  const target = cleanRel ? path.resolve(baseRoot, cleanRel) : path.resolve(baseRoot);
  if (!(allowRoot ? isPathInsideOrSame(baseRoot, target) : isStrictSubpath(baseRoot, target))) {
    throw new Error("Target path escapes the allowed user folder.");
  }
  await assertNoSymlinkPath(baseRoot, target);
  return { scope: cleanScope, baseRoot, rel: cleanRel, target };
}

function sendToRecycleBinPs(targetPath, isDir) {
  return runTypedPsWithEnv(
    "Add-Type -AssemblyName Microsoft.VisualBasic; " +
    "$p = $env:ULTRON_TRASH_PATH; " +
    "if ($env:ULTRON_TRASH_ISDIR -eq '1') { " +
    "  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') " +
    "} else { " +
    "  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') " +
    "}; " +
    "'{\"ok\":true}'",
    { ULTRON_TRASH_PATH: targetPath, ULTRON_TRASH_ISDIR: isDir ? "1" : "0" },
    10000
  );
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
    filter = "",
    overwrite = false,
    limit = 100,
    dryRun = false
  } = {},
  { rootsOverride = null } = {}
) {
  const act = String(action || "").trim().toLowerCase();
  const validActions = new Set(["roots", "list", "info", "read_text", "mkdir", "copy", "move", "rename", "trash"]);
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
    const entries = await fsp.readdir(resolved.target, { withFileTypes: true });
    const needle = String(filter || "").trim().toLowerCase();
    const maxItems = Math.max(1, Math.min(200, Math.round(Number(limit) || 100)));
    const items = [];
    for (const ent of entries) {
      if (ent.isSymbolicLink() || SENSITIVE_FILE_NAME_RE.test(ent.name)) continue;
      if (needle && !ent.name.toLowerCase().includes(needle)) continue;
      const full = path.join(resolved.target, ent.name);
      const st = await fsp.lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      items.push({
        name: ent.name,
        relativePath: resolved.rel ? path.join(resolved.rel, ent.name) : ent.name,
        type: ent.isDirectory() ? "directory" : "file",
        size: ent.isDirectory() ? 0 : st.size,
        modifiedAt: st.mtime.toISOString()
      });
      if (items.length >= maxItems) break;
    }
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

  // trash (Recycle Bin)
  const resolved = await resolveScopedTarget(scope, relPath, roots, { allowRoot: false });
  assertNotSensitiveFileName(resolved.rel);
  const st = await fsp.lstat(resolved.target);
  if (st.isSymbolicLink()) throw new Error("Symbolic links cannot be trashed.");
  if (dryRun) {
    return { ok: true, dryRun: true, action: act, scope: resolved.scope, path: resolved.target, recycleBin: true };
  }
  await sendToRecycleBinPs(resolved.target, st.isDirectory());
  appendAuditEntry({
    trustTier: "L2",
    action: "user_files_trash",
    actor: "daily-os-tools",
    detail: { scope: resolved.scope, path: resolved.target, recycleBin: true }
  });
  await logEvent("system", `Moved to Recycle Bin: ${resolved.rel}`).catch(() => {});
  return { ok: true, action: act, scope: resolved.scope, path: resolved.target, recycleBin: true };
}

function isBlockedLaunchCandidate(nameOrTarget) {
  const val = String(nameOrTarget || "").trim();
  if (!val) return true;
  if (/^https?:\/\//i.test(val)) return true;
  if (BLOCKED_LAUNCH_EXT_RE.test(val)) return true;
  if (BLOCKED_LAUNCH_RE.test(val) || BLOCKED_LAUNCH_RE.test(path.basename(val))) return true;
  return false;
}

/**
 * Discovers installed Windows applications from Shell AppsFolder & Registry App Paths (safe entries only).
 */
export async function discoverInstalledApps({ query = "", limit = 50, refresh = false } = {}) {
  const maxItems = Math.max(1, Math.min(500, Math.round(Number(limit) || 50)));
  const cleanQuery = String(query || "").trim().toLowerCase();

  let items = cachedApps.items;
  if (refresh || !items.length || (Date.now() - cachedApps.at) > 60000) {
    if (process.platform === "win32") {
      const ps = await runTypedPsWithEnv(
        "$list = New-Object System.Collections.Generic.List[object]; " +
        "$seen = New-Object System.Collections.Generic.HashSet[string] ([StringComparer]::OrdinalIgnoreCase); " +
        "try { " +
        "  $shell = New-Object -ComObject Shell.Application; " +
        "  foreach ($it in $shell.NameSpace('shell:AppsFolder').Items()) { " +
        "    $n = [string]$it.Name; $p = [string]$it.Path; " +
        "    if (-not $n -or -not $p) { continue }; " +
        "    if ($p -match '^https?://' -or $p -match '\\.(html?|url|chm)$') { continue }; " +
        "    if ($seen.Add($n + '|' + $p)) { " +
        "      $kind = if ($p -match '^[A-Za-z]:\\\\' -and $p -match '\\.exe$') { 'exe' } else { 'aumid' }; " +
        "      $list.Add([pscustomobject]@{name=$n; target=$p; kind=$kind; source='shell:AppsFolder'}) " +
        "    } " +
        "  } " +
        "} catch {}; " +
        "foreach ($regRoot in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*', 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*')) { " +
        "  try { " +
        "    Get-ItemProperty $regRoot -ErrorAction SilentlyContinue | ForEach-Object { " +
        "      $exePath = [string]$_.'(default)' -replace '^\"|\"$',''; " +
        "      if ($exePath -and $exePath -match '\\.exe$' -and (Test-Path -LiteralPath $exePath)) { " +
        "        $stem = [IO.Path]::GetFileNameWithoutExtension($_.PSChildName); " +
        "        if ($stem -and $seen.Add($stem + '|' + $exePath)) { " +
        "          $list.Add([pscustomobject]@{name=$stem; target=$exePath; kind='exe'; source='AppPaths'}) " +
        "        } " +
        "      } " +
        "    } " +
        "  } catch {} " +
        "}; " +
        "@($list | Sort-Object name) | ConvertTo-Json -Compress",
        {},
        15000
      ).catch(() => ({ stdout: "[]" }));
      const raw = parseJsonOutput(ps.stdout, []);
      const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
      items = arr.filter(x => x && x.name && x.target && !isBlockedLaunchCandidate(x.name) && !isBlockedLaunchCandidate(x.target));
      cachedApps = { at: Date.now(), items };
    }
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

function spawnAppDetached(exe, args = [], { windowsHide = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide });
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

/**
 * Launches a preset application or any safe installed Windows application by name/AUMID.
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
    throw new Error(`No safe installed application matching '${raw}' was found. Call windows_installed_apps to inspect available apps.`);
  }
  if (isBlockedLaunchCandidate(chosen.name) || isBlockedLaunchCandidate(chosen.target)) {
    throw new Error("Resolved application is blocked by ULTRON safety policy.");
  }

  let spawnCmd;
  let spawnArgs;
  if (chosen.kind === "aumid") {
    if (!SAFE_AUMID_RE.test(chosen.target)) {
      throw new Error("Invalid Application User Model ID.");
    }
    spawnCmd = "explorer.exe";
    spawnArgs = [`shell:AppsFolder\\${chosen.target}`];
  } else {
    if (/\.exe$/i.test(chosen.target) && path.isAbsolute(chosen.target) && !fsSync.existsSync(chosen.target)) {
      throw new Error(`Resolved executable does not exist on disk: ${chosen.target}`);
    }
    spawnCmd = chosen.target;
    spawnArgs = [];
  }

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

  const { pid } = await spawnAppDetached(spawnCmd, spawnArgs);
  appendAuditEntry({ trustTier: "L2", action: "launch_app", actor: "daily-os-tools", detail: { app: chosen.name, source: chosen.source, target: chosen.target } });
  await logEvent("computer", "ULTRON launched an application", { app: chosen.name, source: chosen.source, pid });
  return { launched: chosen.name, executable: chosen.target, kind: chosen.kind, source: chosen.source, pid };
}

/**
 * Lists or safely closes/stops user-session Windows processes (excluding critical OS/security/ULTRON processes).
 */
export async function manageWindowsProcesses({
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
    if (process.platform === "win32" && String(sortBy || "memory").toLowerCase() === "memory") {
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
        return { ok: true, action: act, count: rows.length, processes: rows, backend: "persistent-native-cpp20" };
      } catch {
        // Fall back to the existing typed PowerShell inventory if the native worker is unavailable.
      }
    }
    const ps = await runTypedPsWithEnv(
      "$me = (Get-Process -Id $PID).SessionId; " +
      "$q = ($env:ULTRON_PROC_QUERY).ToLowerInvariant(); " +
      "$rows = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object { " +
      "  $pName = [string]$_.ProcessName; $title = [string]$_.MainWindowTitle; " +
      "  if ($q -and ($pName.ToLowerInvariant() -notlike \"*$q*\") -and ($title.ToLowerInvariant() -notlike \"*$q*\")) { return }; " +
      "  $exe = ''; try { $exe = [string]$_.Path } catch {}; " +
      "  $cpu = 0.0; try { if ($null -ne $_.CPU) { $cpu = [math]::Round([double]$_.CPU, 2) } } catch {}; " +
      "  [pscustomobject]@{pid=[int]$_.Id; name=$pName; ramMB=[math]::Round($_.WorkingSet64/1MB,1); cpuSeconds=$cpu; sessionId=[int]$_.SessionId; sameSession=($_.SessionId -eq $me); mainWindowTitle=$title; path=$exe} " +
      "}); " +
      "@($rows) | ConvertTo-Json -Compress",
      { ULTRON_PROC_QUERY: cleanQuery },
      12000
    );
    const raw = parseJsonOutput(ps.stdout, []);
    const arr = (Array.isArray(raw) ? raw : (raw ? [raw] : [])).map(p => ({
      ...p,
      protected: p.pid <= 4 || p.pid === process.pid || p.pid === process.ppid || PROTECTED_PROCESS_NAMES.has(String(p.name || "").toLowerCase())
    }));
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

  const listRes = await manageWindowsProcesses({ action: "list", query: targetPid > 0 ? "" : targetName, limit: 1000 });
  const matches = listRes.processes.filter(p => (
    targetPid > 0 ? p.pid === targetPid : p.name.toLowerCase() === targetName.toLowerCase()
  ));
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

  const psStop = await runTypedPsWithEnv(
    "$tid = [int]$env:ULTRON_STOP_PID; $forceFlag = ($env:ULTRON_STOP_FORCE -eq '1'); " +
    "$p = Get-Process -Id $tid -ErrorAction Stop; " +
    "$method = 'graceful_close'; " +
    "if (-not $forceFlag -and $p.MainWindowHandle -ne 0) { " +
    "  $null = $p.CloseMainWindow(); " +
    "  $exited = $p.WaitForExit(1500); " +
    "  if (-not $exited) { @{ok=$false; method='graceful_close'; exited=$false; error='Window did not close within 1500ms; retry with force:true if needed.'} | ConvertTo-Json -Compress; exit 0 } " +
    "} elseif ($forceFlag) { " +
    "  $method = 'stop_process_force'; " +
    "  Stop-Process -Id $tid -Force -ErrorAction Stop; " +
    "} else { " +
    "  @{ok=$false; method='graceful_close'; exited=$false; error='Process has no main window; pass force:true to stop it.'} | ConvertTo-Json -Compress; exit 0 " +
    "}; " +
    "@{ok=$true; method=$method; exited=$true; pid=$tid; name=$p.ProcessName} | ConvertTo-Json -Compress",
    { ULTRON_STOP_PID: String(target.pid), ULTRON_STOP_FORCE: force === true ? "1" : "0" },
    10000
  );
  const stopResult = parseJsonOutput(psStop.stdout, { ok: false, error: psStop.stderr || "Failed to stop process." });
  appendAuditEntry({
    trustTier: force ? "L3" : "L2",
    action: "windows_process_stop",
    actor: "daily-os-tools",
    detail: { pid: target.pid, name: target.name, force: Boolean(force), purpose: cleanPurpose, ok: Boolean(stopResult.ok) }
  });
  if (stopResult.ok) {
    await logEvent("system", `Stopped process ${target.name} (PID ${target.pid})`, { method: stopResult.method }).catch(() => {});
  }
  return { ...stopResult, pid: target.pid, name: target.name };
}

/**
 * Returns terminal display width for a single Unicode codepoint (CJK/Fullwidth/Emoji = 2, combining = 0).
 */
function codePointDisplayWidth(cp) {
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x200b && cp <= 0x200d) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 || cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2;
  return 1;
}

function stringDisplayWidth(text) {
  let width = 0;
  for (const ch of String(text || "")) {
    width += codePointDisplayWidth(ch.codePointAt(0));
  }
  return width;
}

function sliceByDisplayColumn(line, startCol, endCol = Infinity) {
  let col = 0;
  let out = "";
  for (const ch of String(line || "")) {
    const w = codePointDisplayWidth(ch.codePointAt(0));
    if (col >= startCol && (endCol === Infinity || col < endCol)) {
      out += ch;
    }
    col += w;
    if (endCol !== Infinity && col >= endCol) break;
  }
  return out;
}

/**
 * Parses fixed-width table output returned by `winget list`, `winget search`, or `winget upgrade`.
 */
export function parseWingetTable(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map(line => (line.includes("\r") ? line.split("\r").pop() : line).replace(/\s+$/, ""));
  const dashIdx = lines.findIndex(line => /^-{5,}\s*$/.test(line.trim()));
  if (dashIdx <= 0) return [];

  const headerLine = lines[dashIdx - 1];
  const cols = [];
  for (const m of headerLine.matchAll(/\S+/g)) {
    cols.push({ key: m[0].toLowerCase(), start: stringDisplayWidth(headerLine.slice(0, m.index)) });
  }
  if (cols.length < 2) return [];

  const items = [];
  for (let i = dashIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (/^\d+\s+upgrades?\s+available\.?/i.test(line.trim()) || /^<additional/i.test(line.trim())) continue;
    if (stringDisplayWidth(line) <= cols[1].start) continue;

    const row = {};
    for (let c = 0; c < cols.length; c++) {
      const start = cols[c].start;
      const end = c + 1 < cols.length ? cols[c + 1].start : Infinity;
      row[cols[c].key] = sliceByDisplayColumn(line, start, end).trim();
    }
    if (row.id) items.push(row);
  }
  return items;
}

const WINGET_INSTALL_LOCK_PATH = path.join(DATA_ROOT, "winget-install.lock");

export function parseWingetShowDetails(stdout) {
  const text = String(stdout || "");
  const foundMatch = text.match(/^Found\s+(.+?)\s+\[([^\]]+)\]/m);
  const pickField = re => {
    const m = text.match(re);
    return m ? m[1].trim() : "";
  };
  const pricing = pickField(/^\s*Pricing:\s*(.+)$/mi);
  const freeTrial = pickField(/^\s*Free Trial:\s*(.+)$/mi);
  const requiresAdmin = /requires\s+administrator\s+access|elevation\s+required|admin(?:istrator)?\s+privileges?/i.test(text);
  const noApplicableInstaller = /no\s+applicable\s+installer\s+found/i.test(text);
  return {
    found: Boolean(foundMatch),
    name: foundMatch ? foundMatch[1].trim() : "",
    id: foundMatch ? foundMatch[2].trim() : "",
    version: pickField(/^\s*Version:\s*(.+)$/mi),
    publisher: pickField(/^\s*Publisher:\s*(.+)$/mi),
    pricing,
    freeTrial,
    installerType: pickField(/^\s*Installer Type:\s*(.+)$/mi),
    installerUrl: pickField(/^\s*Installer Url:\s*(.+)$/mi),
    requiresAdmin,
    subscriptionRequired: /^subscription$/i.test(pricing) || /qualifying\s+.*\s+subscription\s+is\s+required/i.test(text),
    noApplicableInstaller
  };
}

export function describeWingetExitCode(exitCode, details = "") {
  const code = Number(exitCode) >>> 0;
  if (code === 0x8A150010) {
    return "WinGet found the package, but no installer is applicable to this Windows system and requested install scope. The requested user-scope install was not completed; do not silently retry with machine scope.";
  }
  if (code === 0x8A150019) {
    return "WinGet reports that this operation requires administrator privileges.";
  }
  if (code === 0x8A150106) {
    return "WinGet reports insufficient memory for installation.";
  }
  if (code === 0x8A150014) {
    return "WinGet found no package matching the specified ID.";
  }
  if (code === 0x8A150011) {
    return "WinGet aborted because the installer security hash did not match.";
  }
  if (code === 0x8A15002B) {
    return "The underlying installer exited with a failure (it may require interactive setup, administrator UAC, or account sign-in).";
  }
  if (code === 0x8A150056 || code === 0x800704C7 || code === 1223 || code === 1602) {
    return "Installation was cancelled or declined at a user/UAC/Store prompt.";
  }
  if (code === 1603) {
    return "The Windows installer returned fatal error 1603 (often missing prerequisites, administrator permissions, or existing conflicting install).";
  }
  if (code === 3010) {
    return "The installer completed but requires a system reboot (exit code 3010).";
  }
  return String(details || ("WinGet exited with code " + code)).slice(0, 800);
}

function acquireWingetInstallLock(packageId) {
  const createLock = () => {
    const fd = fsSync.openSync(WINGET_INSTALL_LOCK_PATH, "wx", 0o600);
    fsSync.writeFileSync(fd, JSON.stringify({
      pid: process.pid,
      packageId,
      startedAt: new Date().toISOString()
    }));
    fsSync.closeSync(fd);
  };
  try {
    createLock();
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    let owner = null;
    try { owner = JSON.parse(fsSync.readFileSync(WINGET_INSTALL_LOCK_PATH, "utf8")); } catch {}
    let ownerAlive = false;
    if (Number(owner?.pid) > 0) {
      try { process.kill(Number(owner.pid), 0); ownerAlive = true; }
      catch (checkError) { ownerAlive = checkError?.code === "EPERM"; }
    }
    const ageMs = owner?.startedAt ? Date.now() - Date.parse(owner.startedAt) : Infinity;
    if (ownerAlive && ageMs < 30 * 60_000) {
      throw new Error("Another WinGet install/upgrade is already running for " + String(owner.packageId || "a package") + ".");
    }
    try { fsSync.unlinkSync(WINGET_INSTALL_LOCK_PATH); } catch {}
    createLock();
  }
  return () => {
    try {
      const owner = JSON.parse(fsSync.readFileSync(WINGET_INSTALL_LOCK_PATH, "utf8"));
      if (Number(owner.pid) === process.pid && owner.packageId === packageId) {
        fsSync.unlinkSync(WINGET_INSTALL_LOCK_PATH);
      }
    } catch {}
  };
}

/**
 * Manages Windows applications via built-in winget CLI (read-only queries + exact-ID user-scope install/upgrade; uninstall stays L5-blocked).
 */
function buildMicrosoftStoreUri({ id = "", query = "" } = {}) {
  const cleanId = String(id || "").trim();
  const cleanQuery = String(query || "").trim();
  if (/^[A-Za-z0-9]{10,16}$/.test(cleanId)) {
    return {
      mode: "pdp",
      id: cleanId,
      uri: `ms-windows-store://pdp/?productid=${encodeURIComponent(cleanId)}`
    };
  }
  const searchTerm = cleanQuery || (SAFE_WINGET_ID_RE.test(cleanId) ? cleanId.replace(/\./g, " ") : "");
  if (searchTerm && SAFE_WINGET_QUERY_RE.test(searchTerm)) {
    return {
      mode: "search",
      query: searchTerm,
      uri: `ms-windows-store://search/?query=${encodeURIComponent(searchTerm)}`
    };
  }
  throw new Error("A valid Store product id or alphanumeric search query is required for open_store.");
}

async function inspectMicrosoftStoreWindow() {
  if (process.platform !== "win32") return { storeWindow: null, visibleControls: [] };
  await new Promise(resolve => setTimeout(resolve, 2200));
  const inv = await runNativeAgentCommand("windows", { max: 30 }, { timeoutMs: 4000 }).catch(() => null);
  const rows = Array.isArray(inv?.windows) ? inv.windows : [];
  const storeWin = rows.find(w =>
    Number(w.hwnd) > 0 &&
    (/microsoft store/i.test(String(w.title || "")) || /WinStore\.App/i.test(String(w.processPath || w.processName || "")))
  ) || null;
  if (!storeWin) return { storeWindow: null, visibleControls: [] };
  const focusRes = await runNativeAgentCommand("focus", { hwnd: Number(storeWin.hwnd) }, { timeoutMs: 3000 }).catch(() => null);
  const tree = await runNativeAgentCommand("uia_tree", { hwnd: Number(storeWin.hwnd), maxDepth: 4, maxNodes: 80 }, { timeoutMs: 5000 }).catch(() => null);
  const nodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
  const controls = [];
  const seen = new Set();
  for (const node of nodes) {
    const label = String(node?.name || "").replace(/\s+/g, " ").trim();
    const ctype = String(node?.controlType || node?.type || "");
    if (!label || label.length > 80) continue;
    if (!/(button|hyperlink|text|tab|menuitem)/i.test(ctype) && !/(install|get|free|trial|buy|sign in|subscribe|adobe|photoshop|open)/i.test(label)) continue;
    if (seen.add(label.toLowerCase())) {
      controls.push(label);
      if (controls.length >= 18) break;
    }
  }
  return {
    storeWindow: { hwnd: Number(storeWin.hwnd), title: storeWin.title || "Microsoft Store", focused: Boolean(focusRes?.ok) },
    visibleControls: controls
  };
}

async function launchMicrosoftStoreProduct({ id = "", query = "", dryRun = false } = {}) {
  assertKillSwitchInactive("microsoft store launch");
  const storeTarget = buildMicrosoftStoreUri({ id, query });
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      action: "open_store",
      ...storeTarget,
      message: "Dry-run validated Microsoft Store product handoff."
    };
  }
  const { pid } = await spawnAppDetached("rundll32.exe", ["url.dll,FileProtocolHandler", storeTarget.uri], { windowsHide: false });
  const inspected = await inspectMicrosoftStoreWindow();
  appendAuditEntry({
    trustTier: "L2",
    action: "winget_open_store",
    actor: "daily-os-tools",
    detail: { ...storeTarget, pid, storeHwnd: inspected.storeWindow?.hwnd || 0 }
  });
  await logEvent("computer", "ULTRON opened Microsoft Store product page", {
    uri: storeTarget.uri,
    hwnd: inspected.storeWindow?.hwnd || 0
  }).catch(() => {});
  return {
    ok: true,
    action: "open_store",
    ...storeTarget,
    pid,
    storeWindow: inspected.storeWindow,
    visibleControls: inspected.visibleControls,
    note: "ULTRON already opened Microsoft Store directly to this product page on the user's desktop. Do NOT tell the user to open Microsoft Store or search for the app, and NEVER ask the user for passwords or credentials in chat; tell them to complete any Microsoft/Adobe sign-in, subscription, or Install/UAC prompt directly in the open Store window."
  };
}

export async function manageWingetApps({
  action = "status",
  query = "",
  id = "",
  scope = "user",
  limit = 20,
  dryRun = false
} = {}) {
  const act = String(action || "status").trim().toLowerCase();
  if (act === "uninstall") {
    throw new Error("winget uninstall is an L5 operation and is blocked from autonomous execution.");
  }
  const validActions = new Set(["status", "list", "search", "upgrades", "show", "install", "upgrade", "open_store"]);
  if (!validActions.has(act)) {
    throw new Error(`Unsupported winget action '${act}'. Valid: ${Array.from(validActions).join(", ")}`);
  }

  if (act === "open_store") {
    return launchMicrosoftStoreProduct({ id, query, dryRun });
  }

  if (act === "status") {
    const res = await runTypedExe("winget.exe", ["--version"], 8000).catch(err => ({ code: 1, stdout: "", stderr: err.message }));
    return {
      ok: res.code === 0 && Boolean(res.stdout),
      action: act,
      installed: res.code === 0 && Boolean(res.stdout),
      version: res.stdout || "",
      error: res.code === 0 ? "" : res.stderr
    };
  }

  const maxItems = Math.max(1, Math.min(50, Math.round(Number(limit) || 20)));
  if (act === "list" || act === "search" || act === "upgrades") {
    const cleanQuery = String(query || "").trim();
    if (act === "search" && (!cleanQuery || !SAFE_WINGET_QUERY_RE.test(cleanQuery))) {
      throw new Error("A safe alphanumeric search query is required for winget search.");
    }
    if (cleanQuery && !SAFE_WINGET_QUERY_RE.test(cleanQuery)) {
      throw new Error("winget query contains disallowed characters.");
    }
    const args = act === "list"
      ? ["list", ...(cleanQuery ? [cleanQuery] : []), "--count", String(maxItems), "--accept-source-agreements", "--disable-interactivity"]
      : act === "search"
        ? ["search", cleanQuery, "--count", String(maxItems), "--accept-source-agreements", "--disable-interactivity"]
        : ["upgrade", "--accept-source-agreements", "--disable-interactivity"];
    if (dryRun) {
      return { ok: true, dryRun: true, action: act, args };
    }
    let res = await runTypedExe("winget.exe", args, 35000);
    let parsed = parseWingetTable(res.stdout).slice(0, maxItems);
    let effectiveQuery = cleanQuery;
    if (act === "search" && !parsed.length) {
      const cleaned = cleanQuery
        .replace(/\b(install|setup|download|update|upgrade|app|apps|software|package|kor|koro|dao|de|plz|please)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      const candidates = [];
      if (cleaned && cleaned.toLowerCase() !== cleanQuery.toLowerCase() && SAFE_WINGET_QUERY_RE.test(cleaned)) {
        candidates.push(cleaned);
      }
      const firstToken = (cleaned || cleanQuery).split(/\s+/).find(t => t.length >= 2 && SAFE_WINGET_QUERY_RE.test(t));
      if (firstToken && firstToken.toLowerCase() !== (cleaned || cleanQuery).toLowerCase() && firstToken.toLowerCase() !== cleanQuery.toLowerCase()) {
        candidates.push(firstToken);
      }
      for (const candidate of candidates) {
        const retryArgs = ["search", candidate, "--count", String(maxItems), "--accept-source-agreements", "--disable-interactivity"];
        const retryRes = await runTypedExe("winget.exe", retryArgs, 35000);
        const retryParsed = parseWingetTable(retryRes.stdout).slice(0, maxItems);
        if (retryParsed.length > 0) {
          res = retryRes;
          parsed = retryParsed;
          effectiveQuery = candidate;
          break;
        }
      }
    }
    const codeU32 = Number(res.code) >>> 0;
    const isEmptySearchExit = act === "search" && codeU32 === 0x8A150014;
    return {
      ok: res.code === 0 || parsed.length > 0 || isEmptySearchExit,
      found: parsed.length > 0,
      action: act,
      ...(effectiveQuery ? { query: effectiveQuery } : {}),
      count: parsed.length,
      items: parsed,
      ...(act === "search" && !parsed.length ? { hint: "0 WinGet packages matched. Try a single short app name, check installed apps with action='list', or search Microsoft Store with action='open_store'." } : {}),
      rawSummary: parsed.length ? undefined : (res.stdout || res.stderr).slice(0, 800)
    };
  }

  const cleanId = String(id || "").trim();
  if (!SAFE_WINGET_ID_RE.test(cleanId)) {
    throw new Error("An exact alphanumeric winget package id (e.g. 'VideoLAN.VLC') is required.");
  }

  if (act === "show") {
    const showScope = scope === "user" || scope === "machine" ? ["--scope", scope] : [];
    if (dryRun) return { ok: true, dryRun: true, action: act, id: cleanId, ...(showScope.length ? { scope } : {}) };
    const res = await runTypedExe("winget.exe", ["show", "--exact", "--id", cleanId, ...showScope, "--accept-source-agreements", "--disable-interactivity"], 25000);
    return {
      ok: res.code === 0,
      action: act,
      id: cleanId,
      ...(showScope.length ? { scope } : {}),
      parsed: parseWingetShowDetails(res.stdout),
      details: res.stdout.slice(0, 6000),
      error: res.code === 0 ? "" : res.stderr.slice(0, 800)
    };
  }

  // install / upgrade
  assertKillSwitchInactive("winget package management");
  const cleanScope = scope === "machine" ? "machine" : "user";
  const args = [
    act,
    "--exact",
    "--id",
    cleanId,
    "--scope",
    cleanScope,
    "--silent",
    "--accept-source-agreements",
    "--accept-package-agreements",
    "--disable-interactivity"
  ];
  if (dryRun) {
    return { ok: true, dryRun: true, action: act, id: cleanId, scope: cleanScope, args };
  }

  let freeDiskMB = null;
  try {
    const root = path.parse(APP_ROOT).root || "C:\\";
    const disk = fsSync.statfsSync(root);
    freeDiskMB = Math.floor((Number(disk.bavail) * Number(disk.bsize)) / (1024 * 1024));
  } catch {}

  const releaseLock = acquireWingetInstallLock(cleanId);
  try {
    // Idempotency check under the global install lock prevents concurrent calls
    // from starting a second copy of the same installer.
    if (act === "install") {
      const before = await runTypedExe("winget.exe", [
        "list", "--exact", "--id", cleanId,
        "--accept-source-agreements", "--disable-interactivity"
      ], 20000).catch(error => ({ code: 1, stdout: "", stderr: error.message }));
      const beforeRows = parseWingetTable(before.stdout);
      const existing = beforeRows.find(row => String(row.id || "").toLowerCase() === cleanId.toLowerCase());
      if (existing) {
        return {
          ok: true,
          action: act,
          id: cleanId,
          alreadyInstalled: true,
          verified: true,
          installedRecord: existing,
          note: "Installer skipped because the exact package ID is already installed."
        };
      }
    }

    const scopedShow = await runTypedExe("winget.exe", [
      "show", "--exact", "--id", cleanId, "--scope", cleanScope,
      "--accept-source-agreements", "--disable-interactivity"
    ], 20000).catch(() => ({ code: 1, stdout: "", stderr: "" }));
    let packageInfo = parseWingetShowDetails(scopedShow.stdout);
    if (packageInfo.found && packageInfo.noApplicableInstaller) {
      const unscopedShow = await runTypedExe("winget.exe", [
        "show", "--exact", "--id", cleanId,
        "--accept-source-agreements", "--disable-interactivity"
      ], 20000).catch(() => ({ code: 1, stdout: "", stderr: "" }));
      const unscopedInfo = parseWingetShowDetails(unscopedShow.stdout);
      if (unscopedInfo.found) packageInfo = { ...unscopedInfo, noApplicableInstaller: true };
      const reasons = [cleanScope === "machine" ? "WinGet found the package, but no '--scope machine' installer is applicable via CLI (msstore/subscription packages may require Adobe Creative Cloud or interactive Microsoft Store install)." : describeWingetExitCode(0x8A150010)];
      if (packageInfo.requiresAdmin) reasons.push("Package metadata states installation requires Administrator access.");
      if (packageInfo.subscriptionRequired) reasons.push(`Pricing is '${packageInfo.pricing || "Subscription"}' (requires qualifying subscription/account).`);
      const errorMsg = reasons.join(" ");
      const storeEligible = Boolean(/^[A-Za-z0-9]{10,16}$/.test(cleanId) || /aka\.ms\/microsoft-store/i.test(unscopedShow.stdout || ""));
      let machineScopeApplicable;
      if (!storeEligible && cleanScope === "user") {
        const machineShow = await runTypedExe("winget.exe", [
          "show", "--exact", "--id", cleanId, "--scope", "machine",
          "--accept-source-agreements", "--disable-interactivity"
        ], 15000).catch(() => ({ code: 1, stdout: "", stderr: "" }));
        const machineInfo = parseWingetShowDetails(machineShow.stdout);
        machineScopeApplicable = Boolean(machineInfo.found && !machineInfo.noApplicableInstaller);
      }
      const storeHandoff = (act === "install" && storeEligible && process.env.ULTRON_WINGET_NO_AUTO_STORE !== "1")
        ? await launchMicrosoftStoreProduct({ id: cleanId }).catch(err => ({ ok: false, error: err.message }))
        : null;
      const freeRamSnapshotMB = Math.round(os.freemem() / (1024 * 1024));
      appendAuditEntry({
        trustTier: "L3",
        action: `winget_${act}`,
        actor: "daily-os-tools",
        detail: {
          id: cleanId,
          scope: cleanScope,
          exitCode: 0x8A150010,
          exitCodeHex: "0x8A150010",
          ok: false,
          verified: false,
          preflightBlocked: true,
          freeRamBeforeMB: freeRamSnapshotMB,
          freeDiskBeforeMB: freeDiskMB
        }
      });
      await logEvent("system", `winget ${act} ${cleanId} preflight blocked (${cleanScope} scope inapplicable)`).catch(() => {});
      return {
        ok: false,
        action: act,
        id: cleanId,
        scope: cleanScope,
        exitCode: 0x8A150010,
        exitCodeHex: "0x8A150010",
        preflightBlocked: true,
        userScopeApplicable: cleanScope === "user" ? false : undefined,
        ...(machineScopeApplicable !== undefined ? { machineScopeApplicable } : {}),
        storeEligible,
        storeOpened: Boolean(storeHandoff?.ok),
        ...(storeEligible ? { storeProductId: cleanId, storeUri: buildMicrosoftStoreUri({ id: cleanId }).uri } : {}),
        ...(storeHandoff?.ok ? { storeWindow: storeHandoff.storeWindow, visibleControls: storeHandoff.visibleControls } : {}),
        packageInfo,
        verification: { checked: false, installed: false, record: null },
        freeRamBeforeMB: freeRamSnapshotMB,
        freeDiskBeforeMB: freeDiskMB,
        error: errorMsg,
        output: (unscopedShow.stdout || scopedShow.stdout || "").slice(0, 900)
      };
    }

    if (freeDiskMB !== null && freeDiskMB < 1536) {
      throw new Error(`WinGet ${act} blocked: only ${freeDiskMB} MB is free on the system drive; at least 1536 MB is required.`);
    }

    let ramBeforeInstallMB = Math.round(os.freemem() / (1024 * 1024));
    if (ramBeforeInstallMB < 1100 && process.env.ULTRON_WINGET_SKIP_OLLAMA_UNLOAD !== "1") {
      const cfg = await readJson("providers.json", {}).catch(() => ({}));
      const localBase = String(cfg?.local?.apiBase || "http://127.0.0.1:11434/v1");
      if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])/i.test(localBase)) {
        await unloadOllamaModels(localBase, "", "", { timeoutMs: 2500 }).catch(() => {});
        ramBeforeInstallMB = Math.round(os.freemem() / (1024 * 1024));
      }
    }
    if (ramBeforeInstallMB < 1100) {
      throw new Error(`WinGet ${act} blocked: only ${ramBeforeInstallMB} MB RAM is free; ULTRON requires at least 1100 MB before installation.`);
    }

    const res = await runTypedExe("winget.exe", args, 120000);
    cachedApps = { at: 0, items: [] };
    let verification = { checked: false, installed: false, record: null };
    if (res.code === 0) {
      const after = await runTypedExe("winget.exe", [
        "list", "--exact", "--id", cleanId,
        "--accept-source-agreements", "--disable-interactivity"
      ], 20000).catch(error => ({ code: 1, stdout: "", stderr: error.message }));
      const afterRows = parseWingetTable(after.stdout);
      const installedRecord = afterRows.find(row => String(row.id || "").toLowerCase() === cleanId.toLowerCase()) || null;
      verification = { checked: true, installed: Boolean(installedRecord), record: installedRecord };
      cachedApps = { at: 0, items: [] };
    }

    appendAuditEntry({
      trustTier: "L3",
      action: `winget_${act}`,
      actor: "daily-os-tools",
      detail: {
        id: cleanId,
        scope: cleanScope,
        exitCode: res.code,
        exitCodeHex: "0x" + (Number(res.code) >>> 0).toString(16).toUpperCase().padStart(8, "0"),
        ok: res.code === 0 && (act !== "install" || verification.installed),
        verified: act !== "install" || verification.installed,
        freeRamBeforeMB: ramBeforeInstallMB,
        freeDiskBeforeMB: freeDiskMB
      }
    });
    await logEvent("system", `winget ${act} ${cleanId} (${res.code === 0 ? "installer-ok" : "exit " + res.code}; verified=${verification.installed})`).catch(() => {});
    return {
      ok: res.code === 0 && (act !== "install" || verification.installed),
      action: act,
      id: cleanId,
      scope: cleanScope,
      exitCode: res.code,
      exitCodeHex: "0x" + (Number(res.code) >>> 0).toString(16).toUpperCase().padStart(8, "0"),
      verification,
      ...(packageInfo?.found ? { packageInfo } : {}),
      freeRamBeforeMB: ramBeforeInstallMB,
      freeDiskBeforeMB: freeDiskMB,
      error: res.code === 0
        ? (act === "install" && !verification.installed ? "Installer exited successfully, but WinGet could not verify the exact package as installed." : "")
        : describeWingetExitCode(res.code, res.stderr || res.stdout),
      output: res.stdout.slice(0, 1200)
    };
  } finally {
    releaseLock();
  }
}

/**
 * Independently re-check an exact package ID through WinGet's installed-package
 * inventory. The runner parameter exists for deterministic tests; production
 * uses the same typed executable wrapper as other WinGet operations.
 */
export async function verifyWingetPackageInstalled(id, { runner = runTypedExe } = {}) {
  const cleanId = String(id || "").trim();
  if (!SAFE_WINGET_ID_RE.test(cleanId)) {
    throw new Error("A valid exact WinGet package ID is required for postcondition verification.");
  }
  const result = await runner("winget.exe", [
    "list", "--exact", "--id", cleanId,
    "--accept-source-agreements", "--disable-interactivity"
  ], 20000);
  const rows = parseWingetTable(String(result?.stdout || ""));
  const installedRecord = rows.find(row => String(row.id || "").toLowerCase() === cleanId.toLowerCase()) || null;
  const commandSucceeded = Number(result?.code) === 0;
  const installed = Boolean(commandSucceeded && installedRecord);
  return {
    ok: installed,
    name: "winget_exact_package_id_present",
    detail: installed
      ? "The exact package ID is present in the current WinGet installed-package inventory."
      : commandSucceeded
        ? "WinGet inventory completed, but the exact package ID was not found."
        : "WinGet installed-package inventory could not be queried.",
    evidence: {
      type: "windows_package_inventory",
      packageId: cleanId,
      commandSucceeded,
      installed,
      version: installedRecord?.version || null,
      source: installedRecord?.source || null
    }
  };
}

const CLI_ANYTHING_ROOT = path.join(APP_ROOT, "ultron-integrations", "CLI-Anything");
const CLI_HUB_EXE = path.join(APP_ROOT, ".venv", "Scripts", "cli-hub.exe");
const CLI_HUB_PYTHON = path.join(APP_ROOT, ".venv", "Scripts", "python.exe");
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
    if (act === "search" && (!cleanQuery || !SAFE_WINGET_QUERY_RE.test(cleanQuery))) {
      throw new Error("A safe search query is required for cli-hub search.");
    }
    if (cleanQuery && !SAFE_WINGET_QUERY_RE.test(cleanQuery)) {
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
    throw new Error(`No local CLI-Anything harness found for '${cleanName}' under ultron-integrations/CLI-Anything.`);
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
