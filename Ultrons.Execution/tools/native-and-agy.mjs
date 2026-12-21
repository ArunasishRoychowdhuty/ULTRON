import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { APP_ROOT, assertKillSwitchInactive as _assertKs, runSubprocess } from "../../Ultrons.Memory/store/store.mjs";
import { getExecutionModeSync } from "../../Ultrons.Security/policy/mode-store.mjs";
import { isAllowedKeyCombo as isAllowedInputKeyCombo } from "./input-policy.mjs";
import { LINUX_AGENT_SCRIPT, resolveLinuxAgentPython, runNativeAgentCommand, getNativeAgentStatus, withDesktopInputLock, releaseNativeInputs, getWaylandPortalStatus, pollDesktopEvents } from "../desktop/native-client.mjs";

export { LINUX_AGENT_SCRIPT };

const runBinary = (exe, args, options = {}) => runSubprocess(exe, args, options);
const assertKillSwitchInactive = () => _assertKs("desktop");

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
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("A valid targetHwnd from linux_windows is required.");
  const windows = await runNativeAgentCommand("windows", {}, { timeoutMs: 8000 });
  const target = Array.isArray(windows.windows) ? windows.windows.find(w => Number(w.hwnd) === hwnd) : null;
  if (!target) throw new Error("Target window is not currently visible.");
  if (target.minimized) {
    throw new Error("Target window is minimized (iconic); restore it before interaction.");
  }
  const image = String(target.processPath || "").toLowerCase();
  if (!image) {
    throw new Error("Target window process image could not be verified.");
  }
  if (/\/(?:sudo|pkexec|gparted|synaptic)$/i.test(image)) {
    throw new Error("Autonomous input is blocked in privilege escalation prompts and disk tools.");
  }
  if (getExecutionModeSync() !== "autonomous" && /\/(?:bash|sh|zsh|fish|dash|csh|tcsh|gnome-terminal(?:-server)?|konsole|kitty|alacritty|xterm|ptyxis|terminator|tilix)$/i.test(image)) {
    throw new Error("Autonomous input is blocked in shells, privilege tools, and package installers.");
  }
  return target;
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
export async function runLinuxDesktopCommand(command, args = {}) {
  if (!fs.existsSync(LINUX_AGENT_SCRIPT)) return { ok: false, built: false, error: "Linux native agent script not found: " + LINUX_AGENT_SCRIPT };

  if (command === "metrics" || command === "windows" || command === "compositor_status" || command === "nervous_status" || command === "inotify_status") {
    return await runNativeAgentCommand(command, {}, { timeoutMs: command === "windows" ? 8000 : 5000 });
  }
  if (command === "screen_ocr") {
    return await runNativeAgentCommand("screen_ocr", args, { timeoutMs: 12000 });
  }
  if (command === "dbus_native") {
    const act = String(args.action || "").trim().toLowerCase();
    const readOnly = new Set(["brightness", "brightness_get", "network_state", "network_details", "wifi_scan", "power_profile", "power_profile_get", "volume_get", "acpi_status", "app_dbus_list", "app_dbus_actions", "dbus_app_list", "dbus_app_actions", "mpris_status"]);
    const isRead = readOnly.has(act) || (act === "power_profile" && !args.profile) || (act === "brightness" && args.percent === undefined);
    if (!args.dryRun && !isRead) assertKillSwitchInactive();
    return await runNativeAgentCommand("dbus_native", args, { timeoutMs: 4000 });
  }
  if (command === "inotify_events") {
    return await runNativeAgentCommand("inotify_events", {
      limit: Math.max(1, Math.min(Number(args.limit) || 25, 100)),
      ...(args.scope ? { scope: String(args.scope) } : {})
    }, { timeoutMs: 3000 });
  }
  if (command === "mpris") {
    return await runNativeAgentCommand("mpris", args, { timeoutMs: 3000 });
  }
  if (command === "audio_app_list" || command === "audio_app_volume" || command === "audio_duck" || command === "audio_unduck") {
    return await runNativeAgentCommand(command, args, { timeoutMs: 3000 });
  }
  if (command === "workspaces" || command === "workspace_switch" || command === "workspace_move_window") {
    if (command !== "workspaces") assertKillSwitchInactive();
    return await runNativeAgentCommand(command, args, { timeoutMs: 4000 });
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
    const output = String(args.output || args.outputPath || "").trim() ||
      path.join(captureRoot, "desktop-" + Date.now() + "-" + randomUUID() + ".png");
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
  if (command === "desktop_events") {
    return await pollDesktopEvents({
      durationMs: args.durationMs,
      maxEvents: args.maxEvents,
      app: args.app,
      eventTypes: args.eventTypes,
      dryRun: Boolean(args.dryRun)
    });
  }
  if (command === "wayland_portal") {
    const portal = String(args.portal || "status").toLowerCase();
    const action = String(args.action || "status").toLowerCase();
    if (portal === "status" || action === "status") {
      return await getWaylandPortalStatus();
    }
    const dryRun = Boolean(args.dryRun);
    if (!dryRun && action === "start") assertKillSwitchInactive();
    const cmdName = portal === "remotedesktop" ? "portal_remotedesktop_session" : "portal_screencast_session";
    return await runNativeAgentCommand(cmdName, {
      action,
      dryRun,
      keepSession: args.keepSession !== false,
      ...(args.sessionHandle ? { sessionHandle: String(args.sessionHandle) } : {}),
      ...(args.parentWindow ? { parentWindow: String(args.parentWindow) } : {}),
      ...(args.restoreToken ? { restoreToken: String(args.restoreToken) } : {}),
      ...(args.sourceTypes ? { sourceTypes: Number(args.sourceTypes) } : {}),
      ...(args.deviceTypes ? { deviceTypes: Number(args.deviceTypes) } : {}),
      ...(args.timeoutMs ? { timeoutMs: Math.max(500, Math.min(Number(args.timeoutMs), 15000)) } : {})
    }, { timeoutMs: Math.max(5000, Math.min(Number(args.timeoutMs) || 8000, 18000)) });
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
    const title = String(args.title || args.app || "").slice(0, 160);
    if (!hwnd && !title) throw new Error("Provide a window hwnd or title.");
    return await withDesktopInputLock("linux_focus", async () => {
      if (hwnd) await verifyVisibleTarget(hwnd);
      return await runNativeAgentCommand("focus", {
        hwnd,
        title,
        screenshotFallback: args.screenshotFallback !== false
      }, { timeoutMs: 6000 });
    });
  }
  if (command === "manage_window") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const hwnd = Number(args.hwnd);
    const titleOrApp = String(args.title || args.app || "").trim();
    if ((!Number.isSafeInteger(hwnd) || hwnd <= 0) && !titleOrApp) throw new Error("A valid window HWND is required.");
    const action = String(args.action || "");
    const commandByAction = {
      minimize: "window_minimize",
      maximize: "window_maximize",
      restore: "window_restore",
      move_resize: "window_move_resize",
      tile: "window_tile",
      ...(getExecutionModeSync() === "autonomous" ? { close_safe: "window_close_safe", close: "window_close_safe" } : {})
    };
    const nativeCommand = commandByAction[action];
    if (!nativeCommand) throw new Error("Window action is not in the autonomous L2 allowlist.");
    return await withDesktopInputLock("linux_manage_window", async () => {
      const common = {
        ...(Number.isSafeInteger(hwnd) && hwnd > 0 ? { hwnd } : {}),
        ...(titleOrApp ? { title: titleOrApp } : {}),
        screenshotFallback: args.screenshotFallback !== false,
        dryRun: Boolean(args.dryRun)
      };
      if (action === "tile") {
        const mode = String(args.mode || "left").trim().toLowerCase();
        return await runNativeAgentCommand(nativeCommand, { ...common, mode }, { timeoutMs: 6000 });
      }
      if (action === "move_resize") {
        const x = Number(args.x), y = Number(args.y), width = Number(args.width), height = Number(args.height);
        if (![x, y, width, height].every(Number.isFinite) || width < 100 || height < 100 || width > 3840 || height > 2160 ||
            x < -3840 || x > 7680 || y < -2160 || y > 4320) {
          throw new Error("Window geometry is outside the supported safety bounds.");
        }
        return await runNativeAgentCommand(nativeCommand, { ...common, x, y, width, height }, { timeoutMs: 6000 });
      }
      return await runNativeAgentCommand(nativeCommand, common, { timeoutMs: 6000 });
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
    return await withDesktopInputLock("linux_uia_action", async () => {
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
    const maxLen = getExecutionModeSync() === "autonomous" ? 4000 : 1200;
    if (!text || text.length > maxLen) throw new Error(`Text payload must contain 1-${maxLen} characters.`);
    const dryRun = Boolean(args.dryRun);
    return await withDesktopInputLock("linux_type_text", async () => {
      if (dryRun) return await runNativeAgentCommand("type_text", { text, dryRun: true }, { timeoutMs: 8000 });
      const isAutoDesktopWide = getExecutionModeSync() === "autonomous" && (!args.targetHwnd || Number(args.targetHwnd) === 0);
      if (isAutoDesktopWide) {
        return await runNativeAgentCommand("type_text", { text, expectedHwnd: 0, dryRun: false }, { timeoutMs: 8000 });
      }
      const { target } = await verifyForegroundTarget(args.targetHwnd);
      const result = await runNativeAgentCommand("type_text", { text, expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: 8000 });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  if (command === "key_combo") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const combo = String(args.combo || "").toUpperCase().replace(/\s+/g, "");
    const isAuto = getExecutionModeSync() === "autonomous";
    const allowedCombo = isAllowedInputKeyCombo(combo, isAuto ? "autonomous" : "normal");
    if (!allowedCombo) {
      throw new Error("Key combination is not in the autonomous L2 allowlist. Destructive/submission shortcuts require a separate owner-approved workflow.");
    }
    const durationMs = args.durationMs !== undefined ? Math.max(0, Math.min(4000, Math.round(Number(args.durationMs) || 0))) : 0;
    const dryRun = Boolean(args.dryRun);
    const cmdTimeout = Math.max(6000, durationMs + 5000);
    return await withDesktopInputLock("linux_key_combo", async () => {
      if (dryRun) return await runNativeAgentCommand("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), dryRun: true }, { timeoutMs: 6000 });
      if (isAuto && (!args.targetHwnd || Number(args.targetHwnd) === 0)) {
        return await runNativeAgentCommand("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), expectedHwnd: 0, dryRun: false }, { timeoutMs: cmdTimeout });
      }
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
    const isAuto = getExecutionModeSync() === "autonomous";
    const extraArgs = isDrag ? { endX, endY, steps } : isHold ? { durationMs } : {};
    const cmdTimeout = Math.max(6000, durationMs + 5000);
    return await withDesktopInputLock("linux_mouse", async () => {
      if (dryRun) {
        return await runNativeAgentCommand("mouse", { x, y, action, ...extraArgs, dryRun: true }, { timeoutMs: 6000 });
      }
      if (isAuto && (!args.targetHwnd || Number(args.targetHwnd) === 0)) {
        return await runNativeAgentCommand("mouse", { x, y, action, ...extraArgs, expectedHwnd: 0, dryRun: false }, { timeoutMs: cmdTimeout });
      }
      const { target } = await verifyForegroundTarget(args.targetHwnd);
      const b = target.bounds || {};
      const left = Number(b.left || 0);
      const top = Number(b.top || 0);
      const right = left + Number(b.width || 0);
      const bottom = top + Number(b.height || 0);
      if (!isAuto && (x < left || x >= right || y < top || y >= bottom ||
          (isDrag && (endX < left || endX >= right || endY < top || endY >= bottom)))) {
        throw new Error(`Mouse coordinates fall outside verified foreground window bounds [${left},${top},${right},${bottom}].`);
      }
      const result = await runNativeAgentCommand("mouse", { x, y, action, ...extraArgs, expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: cmdTimeout });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  throw new Error("Unsupported or approval-gated Linux desktop command: " + command);
}

export async function runNativeLinuxPerceive(mode = "metrics", targetPath = "") {
  const map = {
    metrics: ["metrics", {}],
    power: ["power", {}],
    windows: ["windows", {}],
    "hardware-drivers": ["hardware_drivers", { filter: String(targetPath || ""), maxDevices: 120 }],
    "audio-devices": ["audio_devices", { flow: String(targetPath || "all") }],
    "camera-devices": ["camera_devices", {}],
    "uia-tree": ["uia_tree", { hwnd: Number(targetPath) || 0, maxDepth: 3, maxNodes: 60 }],
    "uia-read-text": ["uia_read_text", { hwnd: Number(targetPath) || 0, target: "", maxChars: 4000 }],
    "desktop-events": ["desktop_events", { durationMs: 250, maxEvents: 25 }],
    "portal-status": ["portal_status", {}],
    "benchmark-input": ["benchmark_input", {}]
  };
  if (mode === "clipboard") return { ok: false, blocked: true, error: "Clipboard access is privacy-sensitive and disabled for automatic agent use." };
  if (mode === "benchmark-input") {
    try {
      const res = await runBinary(resolveLinuxAgentPython(), [LINUX_AGENT_SCRIPT, "benchmark-input"], { timeoutMs: 12000 });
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

export async function checkGitAvailability() {
  const gitCandidates = ["/usr/bin/git", "/usr/local/bin/git", "git"];
  const gitExe = gitCandidates.find(candidate => candidate === "git" || fs.existsSync(candidate)) || "git";
  try {
    const res = await runBinary(gitExe, ["--version"], { timeoutMs: 5000 });
    const repoInitialized = fs.existsSync(path.join(APP_ROOT, ".git"));
    let branch = "";
    let headCommit = "";
    let dirtyCount = 0;
    if (res.code === 0 && repoInitialized) {
      const rev = await runBinary(gitExe, ["rev-parse", "--short", "HEAD"], { cwd: APP_ROOT, timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: "" }));
      const br = await runBinary(gitExe, ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: APP_ROOT, timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: "" }));
      const st = await runBinary(gitExe, ["status", "--porcelain"], { cwd: APP_ROOT, timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: "" }));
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
