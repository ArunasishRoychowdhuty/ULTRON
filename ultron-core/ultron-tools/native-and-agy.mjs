import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { APP_ROOT, DATA_ROOT } from "../ultron-memory/store.mjs";
import { runNativeAgentCommand, getNativeAgentStatus, withDesktopInputLock, releaseNativeInputs } from "../ultron-desktop/native-client.mjs";

export const WIN_AGENT_EXE = process.env.ULTRON_WIN_AGENT_EXE ||
  path.join(APP_ROOT, "ultron-engines", "ultron-windows-native", "build", "ultron_win_agent.exe");
export const AGY_ENGINE_ROOT = path.join(APP_ROOT, "ultron-engines", "ultron-antigravity-engine");
export const AGY_PYTHON_EXE = process.env.ULTRON_PYTHON_EXE ||
  path.join(APP_ROOT, ".venv", "Scripts", "python.exe");

function runBinary(exe, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: options.cwd || APP_ROOT,
      env: options.env || process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "", settled = false;
    const timeoutMs = options.timeoutMs || 15000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(path.basename(exe) + " timed out after " + timeoutMs + " ms"));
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

function assertKillSwitchInactive() {
  if (fs.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error("ULTRON emergency kill-switch is active; desktop actions are blocked.");
  }
}

function validatePurpose(purpose) {
  const text = String(purpose || "").trim();
  if (text.length < 8 || text.length > 300) {
    throw new Error("A clear action purpose (8-300 characters) is required.");
  }
  const highRisk = /\b(delete|remove|uninstall|format|wipe|reset|shutdown|restart|send|submit|publish|purchase|payment|pay|install|driver|registry|service|firewall|defender|security|credential|password|account|share|post|message|email|transfer|encrypt|decrypt|factory reset)\b/i;
  if (highRisk.test(text)) {
    throw new Error("This action appears destructive, external, or security-sensitive. It is not allowed through autonomous L2 desktop input.");
  }
  return text;
}

export async function verifyVisibleTarget(targetHwnd) {
  const hwnd = Number(targetHwnd);
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("A valid targetHwnd from windows_list is required.");
  const windows = await runNativeAgentCommand("windows", {}, { timeoutMs: 8000 });
  const target = Array.isArray(windows.windows) ? windows.windows.find(w => Number(w.hwnd) === hwnd) : null;
  if (!target) throw new Error("Target window is not currently visible.");
  if (target.minimized) {
    throw new Error("Target window is minimized (iconic); restore it before interaction.");
  }
  const image = String(target.processPath || "").toLowerCase();
  if (!image) {
    throw new Error("Target window process image could not be verified (elevated or protected process).");
  }
  if (/(\\powershell\.exe|\\pwsh\.exe|\\cmd\.exe|\\windowsterminal\.exe|\\wt\.exe|\\regedit\.exe|\\taskmgr\.exe|\\msiexec\.exe)$/i.test(image)) {
    throw new Error("Autonomous input is blocked in shells, registry editors, Task Manager, and installers.");
  }
  return target;
}

function switchForegroundWindowVerified(hwnd) {
  const target = Number(hwnd);
  if (!Number.isSafeInteger(target) || target <= 0) {
    return { ok: false, error: "A valid HWND is required for the foreground fallback." };
  }
  const ps = [
    "$target = [IntPtr]" + target,
    "Add-Type -TypeDefinition @' ",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class UltronFocusFallback {",
    "  [DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr hwnd);",
    "  [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr hwnd);",
    "  [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr hwnd);",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\")] public static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);",
    "}",
    "'@",
    "$visible = [UltronFocusFallback]::IsWindow($target) -and [UltronFocusFallback]::IsWindowVisible($target) -and -not [UltronFocusFallback]::IsIconic($target)",
    "$before = [UltronFocusFallback]::GetForegroundWindow().ToInt64()",
    "if ($visible -and $before -ne $target.ToInt64()) { [UltronFocusFallback]::SwitchToThisWindow($target, $true); Start-Sleep -Milliseconds 45 }",
    "$after = [UltronFocusFallback]::GetForegroundWindow().ToInt64()",
    "[pscustomobject]@{ok=($visible -and $after -eq $target.ToInt64());targetHwnd=$target.ToInt64();beforeHwnd=$before;foregroundHwnd=$after;visible=$visible} | ConvertTo-Json -Compress"
  ].join("\n");
  try {
    const raw = execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps
    ], {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_DATA_DIR: DATA_ROOT },
      windowsHide: true,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const result = JSON.parse(String(raw || "").trim());
    return {
      ok: result.ok === true,
      focusedHwnd: Number(result.ok ? result.foregroundHwnd : 0),
      foregroundHwnd: Number(result.foregroundHwnd || 0),
      fallback: "SwitchToThisWindow",
      beforeHwnd: Number(result.beforeHwnd || 0),
      error: result.ok ? "" : "Foreground fallback did not verify the requested HWND."
    };
  } catch (error) {
    return { ok: false, focusedHwnd: 0, fallback: "SwitchToThisWindow", error: String(error?.message || error) };
  }
}
async function verifyForegroundTarget(targetHwnd) {
  const target = await verifyVisibleTarget(targetHwnd);
  const metrics = await runNativeAgentCommand("metrics", {}, { timeoutMs: 5000 });
  if (Number(metrics.foregroundHwnd) !== Number(targetHwnd)) {
    throw new Error("Foreground window changed. Refusing input because targetHwnd is not the active window.");
  }
  return { metrics, target };
}

function validateSafeUiaTargetLabel(targetLabel) {
  const label = String(targetLabel || "").trim();
  if (!label || label.length > 200) throw new Error("A UIA target name or automationId (1-200 chars) is required.");
  const risky = /\b(delete|remove|uninstall|format|wipe|reset|erase|send|submit|publish|purchase|payment|pay|checkout|transfer|approve|allow|grant|elevate|yes|continue as admin)\b/i;
  if (risky.test(label)) {
    throw new Error("UIA target label appears destructive, external-submit, or security-sensitive; blocked without owner approval.");
  }
  return label;
}

/**
 * Typed user-session desktop interface.
 * Arbitrary shell, clipboard reads, and unverified/out-of-bounds actions are blocked.
 */
export async function runWindowsDesktopCommand(command, args = {}) {
  if (process.platform !== "win32") return { ok: false, supported: false, error: "Windows desktop control is available only on Windows." };
  if (!fs.existsSync(WIN_AGENT_EXE)) return { ok: false, built: false, error: "Native C++20 agent binary not found: " + WIN_AGENT_EXE };

  if (command === "metrics" || command === "windows") {
    return await runNativeAgentCommand(command, {}, { timeoutMs: command === "windows" ? 8000 : 5000 });
  }
  if (command === "uia_tree") {
    const depth = Math.max(1, Math.min(Number(args.maxDepth) || 3, 4));
    const nodes = Math.max(1, Math.min(Number(args.maxNodes) || 60, 120));
    const hwnd = Number(args.hwnd) || 0;
    return await runNativeAgentCommand("uia_tree", { hwnd, maxDepth: depth, maxNodes: nodes }, { timeoutMs: 12000 });
  }
  if (command === "uia_read_text") {
    const hwnd = Number(args.hwnd) || 0;
    const target = String(args.target || "").slice(0, 200);
    const maxChars = Math.max(1, Math.min(Number(args.maxChars) || 4000, 20000));
    return await runNativeAgentCommand("uia_read_text", { hwnd, target, maxChars }, { timeoutMs: 10000 });
  }
  if (command === "screen_grab") {
    const captureRoot = path.join(DATA_ROOT, "captures");
    fs.mkdirSync(captureRoot, { recursive: true });
    const output = path.join(captureRoot, "desktop-" + Date.now() + "-" + randomUUID() + ".bmp");
    const hwnd = Number(args.hwnd) || 0;
    const result = await runNativeAgentCommand("screen_grab", { output, timeoutMs: 250, hwnd }, { timeoutMs: 15000 });
    if (!result.ok) {
      fs.rmSync(output, { force: true });
      return { ...result, captureSaved: false };
    }
    return { ...result, captureSaved: true, privacy: "Saved locally under ULTRON data; not automatically uploaded." };
  }
  if (command === "power") {
    return await runNativeAgentCommand("power", {}, { timeoutMs: 5000 });
  }
  if (command === "hardware_drivers") {
    const filter = String(args.filter || "").slice(0, 64);
    const maxDevices = Math.max(1, Math.min(Number(args.maxDevices) || 120, 250));
    return await runNativeAgentCommand("hardware_drivers", { filter, maxDevices }, { timeoutMs: 8000 });
  }
  if (command === "serial_ports") {
    const maxPorts = Math.max(1, Math.min(Number(args.maxPorts) || 64, 128));
    return await runNativeAgentCommand("serial_ports", { maxPorts }, { timeoutMs: 8000 });
  }
  if (command === "audio_devices") {
    const flow = String(args.flow || "all").slice(0, 24);
    return await runNativeAgentCommand("audio_devices", { flow }, { timeoutMs: 8000 });
  }
  if (command === "audio_capture") {
    const dryRun = Boolean(args.dryRun);
    if (!dryRun) assertKillSwitchInactive();
    const deviceIndex = args.deviceIndex !== undefined ? Number(args.deviceIndex) : -1;
    const durationMs = Math.max(50, Math.min(Number(args.durationMs) || 350, 5000));
    let wavPath = "";
    if (!dryRun && args.saveWav === true) {
      const capDir = path.join(DATA_ROOT, "captures");
      fs.mkdirSync(capDir, { recursive: true });
      wavPath = path.join(capDir, "mic-" + Date.now() + "-" + randomUUID() + ".wav");
    }
    return await runNativeAgentCommand("audio_capture", { deviceIndex, durationMs, wavPath, dryRun }, { timeoutMs: durationMs + 6000 });
  }
  if (command === "audio_volume") {
    const dryRun = Boolean(args.dryRun);
    const action = String(args.action || "get").toLowerCase();
    if (!dryRun && action !== "get") assertKillSwitchInactive();
    const level = args.level !== undefined ? Number(args.level) : -1;
    const mute = Boolean(args.mute);
    return await runNativeAgentCommand("audio_volume", { action, level, mute, dryRun }, { timeoutMs: 5000 });
  }
  if (command === "camera_devices") {
    return await runNativeAgentCommand("camera_devices", {}, { timeoutMs: 8000 });
  }
  if (command === "camera_capture") {
    const dryRun = Boolean(args.dryRun);
    if (!dryRun) assertKillSwitchInactive();
    const deviceIndex = Math.max(0, Number(args.deviceIndex) || 0);
    const timeoutMs = Math.max(500, Math.min(Number(args.timeoutMs) || 4000, 15000));
    let output = "";
    if (!dryRun) {
      const captureRoot = path.join(DATA_ROOT, "captures");
      fs.mkdirSync(captureRoot, { recursive: true });
      output = path.join(captureRoot, "camera-" + Date.now() + "-" + randomUUID() + ".bmp");
    }
    const result = await runNativeAgentCommand("camera_capture", { deviceIndex, output, timeoutMs, dryRun }, { timeoutMs: timeoutMs + 5000 });
    if (!dryRun && !result?.ok && output) {
      fs.rmSync(output, { force: true });
    }
    return result;
  }
  if (command === "focus") {
    assertKillSwitchInactive();
    const hwnd = Number(args.hwnd) || 0;
    const title = String(args.title || "").slice(0, 160);
    if (!hwnd && !title) throw new Error("Provide a window hwnd or title.");
    return await withDesktopInputLock("windows_focus", async () => {
      if (hwnd) await verifyVisibleTarget(hwnd);
      const native = await runNativeAgentCommand("focus", { hwnd, title }, { timeoutMs: 6000 });
      if (native?.ok === true && (!hwnd || Number(native.focusedHwnd) === hwnd)) return native;
      if (!hwnd) return native;
      const fallback = switchForegroundWindowVerified(hwnd);
      return fallback.ok
        ? { ...fallback, nativeFocusError: native?.error || "Native focus did not reach the requested HWND." }
        : { ...native, ok: false, focusedHwnd: 0, foregroundHwnd: fallback.foregroundHwnd || native?.foregroundHwnd || 0, fallback: fallback.fallback, fallbackError: fallback.error };
    });
  }
  if (command === "manage_window") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const hwnd = Number(args.hwnd);
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("A valid window HWND is required.");
    const action = String(args.action || "");
    const commandByAction = {
      minimize: "window_minimize",
      maximize: "window_maximize",
      restore: "window_restore",
      move_resize: "window_move_resize"
    };
    const nativeCommand = commandByAction[action];
    if (!nativeCommand) throw new Error("Window action is not in the autonomous L2 allowlist.");
    return await withDesktopInputLock("windows_manage_window", async () => {
      if (action === "move_resize") {
        const x = Number(args.x), y = Number(args.y), width = Number(args.width), height = Number(args.height);
        if (![x, y, width, height].every(Number.isFinite) || width < 100 || height < 100 || width > 3840 || height > 2160 ||
            x < -3840 || x > 7680 || y < -2160 || y > 4320) {
          throw new Error("Window geometry is outside the supported safety bounds.");
        }
        return await runNativeAgentCommand(nativeCommand, { hwnd, x, y, width, height, dryRun: false }, { timeoutMs: 6000 });
      }
      return await runNativeAgentCommand(nativeCommand, { hwnd, dryRun: false }, { timeoutMs: 6000 });
    });
  }
  if (command === "uia_action") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const label = validateSafeUiaTargetLabel(args.target);
    const action = String(args.action || "auto").toLowerCase();
    const allowedActions = new Set(["auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"]);
    if (!allowedActions.has(action)) {
      throw new Error("Unsupported UIA action: " + action);
    }
    const value = String(args.value || "");
    if (action === "set_text" && value.length > 2000) {
      throw new Error("UIA set_text value exceeds 2000 character limit.");
    }
    const dryRun = Boolean(args.dryRun);
    return await withDesktopInputLock("windows_uia_action", async () => {
      const target = (action === "click" || action === "center_click")
        ? (await verifyForegroundTarget(args.targetHwnd)).target
        : await verifyVisibleTarget(args.targetHwnd);
      const res = await runNativeAgentCommand(
        "uia_action",
        { hwnd: Number(args.targetHwnd), target: label, action, value, dryRun },
        { timeoutMs: 10000 }
      );
      return { ...res, targetWindow: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  if (command === "release_inputs") {
    // Emergency input release must always be allowed even while kill-switch is active.
    return await releaseNativeInputs({
      trackedOnly: Boolean(args.trackedOnly),
      ...(args.target ? { target: String(args.target) } : {})
    });
  }
  if (command === "type_text") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const text = String(args.text || "");
    if (!text || text.length > 1200) throw new Error("Text payload must contain 1-1200 characters.");
    const dryRun = Boolean(args.dryRun);
    return await withDesktopInputLock("windows_type_text", async () => {
      if (dryRun) return await runNativeAgentCommand("type_text", { text, dryRun: true }, { timeoutMs: 8000 });
      const { target } = await verifyForegroundTarget(args.targetHwnd);
      const result = await runNativeAgentCommand("type_text", { text, expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: 8000 });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  if (command === "key_combo") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const combo = String(args.combo || "").toUpperCase().replace(/\s+/g, "");
    const safeCombos = new Set([
      "CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+Y", "CTRL+F",
      "CTRL+L", "CTRL+N", "CTRL+O", "CTRL+TAB", "CTRL+SHIFT+TAB", "SHIFT+TAB",
      "CTRL+HOME", "CTRL+END", "CTRL+UP", "CTRL+DOWN", "ALT+LEFT", "ALT+RIGHT",
      "ALT+TAB", "TAB", "ESC", "SPACE", "W", "A", "S", "D",
      "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END", "PAGEUP", "PAGEDOWN", "F5"
    ]);
    if (!safeCombos.has(combo)) {
      throw new Error("Key combination is not in the autonomous L2 allowlist. Destructive/submission shortcuts require a separate owner-approved workflow.");
    }
    const durationMs = args.durationMs !== undefined ? Math.max(0, Math.min(4000, Math.round(Number(args.durationMs) || 0))) : 0;
    const dryRun = Boolean(args.dryRun);
    const cmdTimeout = Math.max(6000, durationMs + 5000);
    return await withDesktopInputLock("windows_key_combo", async () => {
      if (dryRun) return await runNativeAgentCommand("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), dryRun: true }, { timeoutMs: 6000 });
      const { target } = await verifyForegroundTarget(args.targetHwnd);
      const result = await runNativeAgentCommand("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: cmdTimeout });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  if (command === "mouse") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const x = Number(args.x);
    const y = Number(args.y);
    if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error("Integer mouse coordinates (x, y) are required.");
    const action = String(args.action || "move").toLowerCase();
    const allowedMouse = new Set(["move", "click", "left_click", "double_click", "right_click", "scroll_up", "scroll_down", "drag", "hold"]);
    if (!allowedMouse.has(action)) throw new Error("Unsupported mouse action: " + action);
    const isDrag = action === "drag";
    const isHold = action === "hold";
    const endX = isDrag ? Number(args.endX) : x;
    const endY = isDrag ? Number(args.endY) : y;
    const steps = isDrag ? Math.max(2, Math.min(20, Math.round(Number(args.steps) || 8))) : 0;
    const durationMs = isHold ? Math.max(50, Math.min(4000, Math.round(Number(args.durationMs) || 300))) : 0;
    if (isDrag && (!Number.isInteger(endX) || !Number.isInteger(endY))) {
      throw new Error("Integer drag end coordinates (endX, endY) are required.");
    }
    const dryRun = Boolean(args.dryRun);
    const extraArgs = isDrag ? { endX, endY, steps } : isHold ? { durationMs } : {};
    const cmdTimeout = Math.max(6000, durationMs + 5000);
    return await withDesktopInputLock("windows_mouse", async () => {
      if (dryRun) {
        return await runNativeAgentCommand("mouse", { x, y, action, ...extraArgs, dryRun: true }, { timeoutMs: 6000 });
      }
      const { target } = await verifyForegroundTarget(args.targetHwnd);
      const b = target.bounds || {};
      const left = Number(b.left || 0);
      const top = Number(b.top || 0);
      const right = left + Number(b.width || 0);
      const bottom = top + Number(b.height || 0);
      if (x < left || x >= right || y < top || y >= bottom ||
          (isDrag && (endX < left || endX >= right || endY < top || endY >= bottom))) {
        throw new Error(`Mouse coordinates fall outside verified foreground window bounds [${left},${top},${right},${bottom}].`);
      }
      const result = await runNativeAgentCommand("mouse", { x, y, action, ...extraArgs, expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: cmdTimeout });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  throw new Error("Unsupported or approval-gated Windows desktop command: " + command);
}

export async function runNativeWindowsPerceive(mode = "metrics", targetPath = "") {
  const map = {
    metrics: ["metrics", {}],
    power: ["power", {}],
    windows: ["windows", {}],
    "hardware-drivers": ["hardware_drivers", { filter: String(targetPath || ""), maxDevices: 120 }],
    "audio-devices": ["audio_devices", { flow: String(targetPath || "all") }],
    "camera-devices": ["camera_devices", {}],
    "uia-tree": ["uia_tree", { hwnd: Number(targetPath) || 0, maxDepth: 3, maxNodes: 60 }],
    "uia-read-text": ["uia_read_text", { hwnd: Number(targetPath) || 0, target: "", maxChars: 4000 }],
    "benchmark-input": ["benchmark_input", {}]
  };
  if (mode === "clipboard") return { ok: false, blocked: true, error: "Clipboard access is privacy-sensitive and disabled for automatic agent use." };
  if (mode === "benchmark-input") {
    try {
      const res = await runBinary(WIN_AGENT_EXE, ["benchmark-input"], { timeoutMs: 12000 });
      if (res.code !== 0 || !res.stdout) return { ok: false, built: getNativeAgentStatus().executableExists, error: res.stderr || "benchmark-input failed" };
      return { built: true, ...JSON.parse(res.stdout) };
    } catch (err) {
      return { ok: false, built: getNativeAgentStatus().executableExists, error: err.message };
    }
  }
  const selected = map[mode];
  if (!selected) throw new Error("Unsupported native perceive mode: " + mode);
  try {
    return { built: true, ...await runNativeAgentCommand(selected[0], selected[1], { timeoutMs: 12000 }) };
  } catch (err) {
    return { ok: false, built: getNativeAgentStatus().executableExists, error: err.message };
  }
}

export async function runAntigravityCli(args = []) {
  if (!fs.existsSync(AGY_PYTHON_EXE)) {
    return { ok: false, installed: false, error: "Python venv not found: " + AGY_PYTHON_EXE };
  }
  const env = {
    ...process.env,
    PYTHONPATH: AGY_ENGINE_ROOT + (process.env.PYTHONPATH ? path.delimiter + process.env.PYTHONPATH : ""),
    ULTRON_APP_ROOT: APP_ROOT,
    ULTRON_DATA_DIR: DATA_ROOT
  };
  const res = await runBinary(AGY_PYTHON_EXE, ["-m", "ultron_agy.cli", ...args], { env, timeoutMs: 25000 });
  if (res.code !== 0 || !res.stdout) {
    try {
      if (res.stdout) return { installed: true, ok: false, code: res.code, ...JSON.parse(res.stdout) };
    } catch {}
    return { ok: false, installed: true, code: res.code, raw: res.stdout, error: res.stderr || res.stdout || ("CLI exited with code " + res.code) };
  }
  try {
    return { installed: true, ...JSON.parse(res.stdout) };
  } catch {
    return { ok: false, installed: true, code: res.code, raw: res.stdout, error: res.stderr || "Invalid JSON from Antigravity CLI." };
  }
}

export async function checkGitAvailability() {
  const localAppData = process.env.LOCALAPPDATA || "";
  const wingetLinks = path.join(localAppData, "Microsoft", "WinGet", "Links");
  const packagesRoot = path.join(localAppData, "Microsoft", "WinGet", "Packages");
  const gitPackageDirs = fs.existsSync(packagesRoot)
    ? fs.readdirSync(packagesRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^Git\.MinGit_/i.test(entry.name))
        .map(entry => path.join(packagesRoot, entry.name))
    : [];
  const gitCandidates = [
    ...gitPackageDirs.flatMap(root => [
      path.join(root, "cmd", "git.exe"),
      path.join(root, "ucrt64", "bin", "git.exe")
    ]),
    path.join(wingetLinks, "git.exe"),
    "git"
  ];
  const gitExe = gitCandidates.find(candidate => candidate === "git" || fs.existsSync(candidate));
  const gitBin = gitExe && gitExe !== "git" ? path.dirname(gitExe) : "";
  const gitUcrt = gitPackageDirs[0] ? path.join(gitPackageDirs[0], "ucrt64", "bin") : "";
  const env = {
    ...process.env,
    PATH: [gitBin, gitUcrt, wingetLinks, process.env.PATH || process.env.Path || ""].filter(Boolean).join(path.delimiter)
  };
  try {
    const res = await runBinary(gitExe || "git", ["--version"], { env, timeoutMs: 5000 });
    const repoInitialized = fs.existsSync(path.join(APP_ROOT, ".git"));
    let branch = "";
    let headCommit = "";
    let dirtyCount = 0;
    if (res.code === 0 && repoInitialized) {
      const rev = await runBinary(gitExe || "git", ["rev-parse", "--short", "HEAD"], { env, cwd: APP_ROOT, timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: "" }));
      const br = await runBinary(gitExe || "git", ["rev-parse", "--abbrev-ref", "HEAD"], { env, cwd: APP_ROOT, timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: "" }));
      const st = await runBinary(gitExe || "git", ["status", "--porcelain"], { env, cwd: APP_ROOT, timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: "" }));
      if (rev.code === 0) headCommit = rev.stdout.trim();
      if (br.code === 0) branch = br.stdout.trim();
      if (st.code === 0) dirtyCount = st.stdout ? st.stdout.split(/\r?\n/).filter(Boolean).length : 0;
    }
    return {
      available: res.code === 0,
      version: res.stdout,
      executable: gitExe || "git",
      repoInitialized,
      branch,
      headCommit,
      dirtyCount
    };
  } catch (err) {
    return { available: false, repoInitialized: fs.existsSync(path.join(APP_ROOT, ".git")), error: err.message };
  }
}
