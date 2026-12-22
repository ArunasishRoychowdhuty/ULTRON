import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { APP_ROOT, DATA_ROOT, assertKillSwitchInactive as _assertKs, runSubprocess } from "../../Ultrons.Memory/store/store.mjs";
import { LINUX_AGENT_EXE, runNativeAgentCommand, getNativeAgentStatus, withDesktopInputLock, releaseNativeInputs, getWaylandPortalStatus, pollDesktopEvents } from "../desktop/native-client.mjs";

export { LINUX_AGENT_EXE };

const runBinary = (exe, args, options = {}) => runSubprocess(exe, args, options);
const assertKillSwitchInactive = () => _assertKs("desktop");

function validatePurpose(purpose) {
  const text = String(purpose || "").trim();
  if (text.length < 8 || text.length > 300) {
    throw new Error("A clear action purpose (8-300 characters) is required.");
  }
  return text;
}

export async function verifyVisibleTarget(targetHwnd, { signal = null } = {}) {
  const hwnd = Number(targetHwnd);
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("A valid targetHwnd from linux_windows is required.");
  const windows = await runNativeAgentCommand("windows", {}, { timeoutMs: 8000, signal });
  const target = Array.isArray(windows.windows) ? windows.windows.find(w => Number(w.hwnd) === hwnd) : null;
  if (!target) throw new Error("Target window is not currently visible.");
  if (target.minimized) {
    throw new Error("Target window is minimized (iconic); restore it before interaction.");
  }
  const image = String(target.processPath || "").toLowerCase();
  if (!image) {
    throw new Error("Target window process image could not be verified.");
  }
  return target;
}

async function verifyForegroundTarget(targetHwnd, { signal = null } = {}) {
  const target = await verifyVisibleTarget(targetHwnd, { signal });
  const metrics = await runNativeAgentCommand("metrics", {}, { timeoutMs: 5000, signal });
  if (Number(metrics.foregroundHwnd) !== Number(targetHwnd)) {
    throw new Error("Foreground window changed. Input not sent because targetHwnd is not the active window.");
  }
  return { metrics, target };
}

function validateSafeUiaTargetLabel(targetLabel) {
  const label = String(targetLabel || "").trim();
  if (!label || label.length > 200) throw new Error("A UIA target name or automationId (1-200 chars) is required.");
  return label;
}

/**
 * Typed user-session desktop interface.
 * Typed desktop input with the kill-switch guard.
 */
export async function runLinuxDesktopCommand(command, args = {}, options = {}) {
  const signal = options?.signal || null;
  if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error(`Desktop command '${command}' aborted.`));
  if (!fs.existsSync(LINUX_AGENT_EXE)) return { ok: false, built: false, error: "Rust native agent binary not found: " + LINUX_AGENT_EXE };
  const execNative = (cmd, payload, opts = {}) => runNativeAgentCommand(cmd, payload, { ...opts, signal });

  if (command === "metrics" || command === "windows" || command === "compositor_status" || command === "nervous_status" || command === "inotify_status") {
    return await execNative(command, {}, { timeoutMs: command === "windows" ? 8000 : 5000 });
  }
  if (command === "screen_ocr") {
    return await execNative("screen_ocr", args, { timeoutMs: 12000 });
  }
  if (command === "dbus_native") {
    const act = String(args.action || "").trim().toLowerCase();
    const readOnly = new Set(["brightness", "brightness_get", "network_state", "network_details", "wifi_scan", "power_profile", "power_profile_get", "volume_get", "acpi_status", "app_dbus_list", "app_dbus_actions", "dbus_app_list", "dbus_app_actions", "mpris_status"]);
    const isRead = readOnly.has(act) || (act === "power_profile" && !args.profile) || (act === "brightness" && args.percent === undefined);
    if (!args.dryRun && !isRead) assertKillSwitchInactive();
    if (act === "brightness_up" || act === "brightness_down") {
      const before = await execNative("dbus_native", { action: "brightness_get" }, { timeoutMs: 4000 }).catch(() => ({ ok: false, brightness: 50 }));
      const step = Math.max(2, Math.min(50, Math.round(Number(args.step) || 10)));
      const basePct = Number.isFinite(Number(before?.brightness)) ? Number(before.brightness) : 50;
      const targetPct = Math.max(5, Math.min(100, Math.round(basePct + (act === "brightness_up" ? step : -step))));
      if (args.dryRun) {
        return { ok: true, dryRun: true, action: act, previousBrightness: basePct, targetBrightness: targetPct, backend: before?.backend || "ubuntu_dbus_native" };
      }
      const setRes = await execNative("dbus_native", { action: "brightness_set", percent: targetPct }, { timeoutMs: 4000 });
      const after = await execNative("dbus_native", { action: "brightness_get" }, { timeoutMs: 4000 }).catch(() => null);
      const livePct = Number.isFinite(Number(after?.brightness)) ? Number(after.brightness) : targetPct;
      const verified = Boolean(setRes?.ok && (!after?.ok || Math.abs(livePct - targetPct) <= 3));
      return { ...setRes, action: act, previousBrightness: basePct, brightness: livePct, verified };
    }
    const res = await execNative("dbus_native", args, { timeoutMs: 4000 });
    if (!args.dryRun && res?.ok && (act === "brightness_set" || (act === "brightness" && args.percent !== undefined))) {
      const after = await execNative("dbus_native", { action: "brightness_get" }, { timeoutMs: 4000 }).catch(() => null);
      if (after?.ok && Number.isFinite(Number(after.brightness))) {
        const expected = Math.max(0, Math.min(100, Number(args.percent ?? res.brightness)));
        return {
          ...res,
          verifiedBrightness: Number(after.brightness),
          verified: Math.abs(Number(after.brightness) - expected) <= 3
        };
      }
    }
    return res;
  }
  if (command === "inotify_events") {
    return await execNative("inotify_events", {
      limit: Math.max(1, Math.min(Number(args.limit) || 25, 100)),
      ...(args.scope ? { scope: String(args.scope) } : {})
    }, { timeoutMs: 3000 });
  }
  if (command === "mpris") {
    return await execNative("mpris", args, { timeoutMs: 3000 });
  }
  if (command === "audio_app_list" || command === "audio_app_volume" || command === "audio_duck" || command === "audio_unduck") {
    return await execNative(command, args, { timeoutMs: 3000 });
  }
  if (command === "workspaces" || command === "workspace_switch" || command === "workspace_move_window") {
    if (command !== "workspaces") assertKillSwitchInactive();
    return await execNative(command, args, { timeoutMs: 4000 });
  }
  if (command === "uia_tree") {
    const depth = Math.max(1, Math.min(Number(args.maxDepth) || 3, 4));
    const nodes = Math.max(1, Math.min(Number(args.maxNodes) || 60, 120));
    const hwnd = Number(args.hwnd) || 0;
    return await execNative("uia_tree", { hwnd, maxDepth: depth, maxNodes: nodes }, { timeoutMs: 12000 });
  }
  if (command === "uia_read_text") {
    const hwnd = Number(args.hwnd) || 0;
    const target = String(args.target || "").slice(0, 200);
    const maxChars = Math.max(1, Math.min(Number(args.maxChars) || 4000, 20000));
    const res = await execNative("uia_read_text", { hwnd, target, maxChars }, { timeoutMs: 10000 });
    const rawText = String(res?.text || "").trim();
    const resolvedHwnd = Number(res?.hwnd || hwnd) || 0;
    if (res?.ok && !target && args.ocrFallback !== false && resolvedHwnd > 0 && rawText.split(/\r?\n/).filter(Boolean).length <= 1 && rawText.length <= 40) {
      const ocr = await execNative("screen_ocr", { hwnd: resolvedHwnd }, { timeoutMs: 12000 }).catch(() => null);
      const ocrText = String(ocr?.text || "").trim();
      if (ocr?.ok && ocrText) {
        const merged = rawText && !ocrText.toLowerCase().includes(rawText.toLowerCase())
          ? `${rawText}\n${ocrText}`
          : ocrText;
        return { ...res, text: merged.slice(0, maxChars), uiaText: rawText, ocrText, ocrFallback: true, ocrImagePath: ocr.imagePath || "" };
      }
    }
    return res;
  }
  if (command === "screen_grab") {
    const captureRoot = path.join(DATA_ROOT, "captures");
    fs.mkdirSync(captureRoot, { recursive: true });
    const output = String(args.output || args.outputPath || "").trim() ||
      path.join(captureRoot, "desktop-" + Date.now() + "-" + randomUUID() + ".png");
    const hwnd = Number(args.hwnd) || 0;
    const result = await execNative("screen_grab", { output, timeoutMs: 250, hwnd }, { timeoutMs: 15000 });
    if (!result.ok) {
      fs.rmSync(output, { force: true });
      return { ...result, captureSaved: false };
    }
    return { ...result, captureSaved: true, privacy: "Saved locally under ULTRON data; not automatically uploaded." };
  }
  if (command === "power") {
    return await execNative("power", {}, { timeoutMs: 5000 });
  }
  if (command === "hardware_drivers") {
    const filter = String(args.filter || "").slice(0, 64);
    const maxDevices = Math.max(1, Math.min(Number(args.maxDevices) || 120, 250));
    return await execNative("hardware_drivers", { filter, maxDevices }, { timeoutMs: 8000 });
  }
  if (command === "serial_ports") {
    const maxPorts = Math.max(1, Math.min(Number(args.maxPorts) || 64, 128));
    return await execNative("serial_ports", { maxPorts }, { timeoutMs: 8000 });
  }
  if (command === "audio_devices") {
    const flow = String(args.flow || "all").slice(0, 24);
    return await execNative("audio_devices", { flow }, { timeoutMs: 8000 });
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
    return await execNative("audio_capture", { deviceIndex, durationMs, wavPath, dryRun }, { timeoutMs: durationMs + 6000 });
  }
  if (command === "audio_volume") {
    const dryRun = Boolean(args.dryRun);
    const action = String(args.action || "get").toLowerCase();
    if (!dryRun && action !== "get") assertKillSwitchInactive();
    const level = args.level !== undefined ? Number(args.level) : -1;
    const mute = Boolean(args.mute);
    return await execNative("audio_volume", { action, level, mute, dryRun }, { timeoutMs: 5000 });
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
    return await execNative(cmdName, {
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
    return await execNative("camera_devices", {}, { timeoutMs: 8000 });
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
    const result = await execNative("camera_capture", { deviceIndex, output, timeoutMs, dryRun }, { timeoutMs: timeoutMs + 5000 });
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
      if (hwnd) await verifyVisibleTarget(hwnd, { signal });
      return await execNative("focus", {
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
      close_safe: "window_close_safe",
      close: "window_close_safe"
    };
    const nativeCommand = commandByAction[action];
    if (!nativeCommand) throw new Error("Unsupported window action: " + action);
    return await withDesktopInputLock("linux_manage_window", async () => {
      const common = {
        ...(Number.isSafeInteger(hwnd) && hwnd > 0 ? { hwnd } : {}),
        ...(titleOrApp ? { title: titleOrApp } : {}),
        screenshotFallback: args.screenshotFallback !== false,
        dryRun: Boolean(args.dryRun)
      };
      if (action === "tile") {
        const mode = String(args.mode || "left").trim().toLowerCase();
        return await execNative(nativeCommand, { ...common, mode }, { timeoutMs: 6000 });
      }
      if (action === "move_resize") {
        const x = Number(args.x), y = Number(args.y), width = Number(args.width), height = Number(args.height);
        if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
          throw new Error("Window geometry requires finite x, y and positive width/height.");
        }
        return await execNative(nativeCommand, { ...common, x, y, width, height }, { timeoutMs: 6000 });
      }
      return await execNative(nativeCommand, common, { timeoutMs: 6000 });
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
        ? (await verifyForegroundTarget(args.targetHwnd, { signal })).target
        : await verifyVisibleTarget(args.targetHwnd, { signal });
      const res = await execNative(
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
    const maxLen = 4000;
    if (!text || text.length > maxLen) throw new Error(`Text payload must contain 1-${maxLen} characters.`);
    const dryRun = Boolean(args.dryRun);
    return await withDesktopInputLock("linux_type_text", async () => {
      if (dryRun) return await execNative("type_text", { text, dryRun: true }, { timeoutMs: 8000 });
      if (!args.targetHwnd || Number(args.targetHwnd) === 0) {
        return await execNative("type_text", { text, expectedHwnd: 0, dryRun: false }, { timeoutMs: 8000 });
      }
      const { target } = await verifyForegroundTarget(args.targetHwnd, { signal });
      const result = await execNative("type_text", { text, expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: 8000 });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  if (command === "key_combo") {
    assertKillSwitchInactive();
    validatePurpose(args.purpose);
    const combo = String(args.combo || "").toUpperCase().replace(/\s+/g, "");
    if (!combo) throw new Error("combo is required for key_combo.");
    const durationMs = args.durationMs !== undefined ? Math.max(0, Math.min(4000, Math.round(Number(args.durationMs) || 0))) : 0;
    const dryRun = Boolean(args.dryRun);
    const cmdTimeout = Math.max(6000, durationMs + 5000);
    return await withDesktopInputLock("linux_key_combo", async () => {
      if (dryRun) return await execNative("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), dryRun: true }, { timeoutMs: 6000 });
      if (!args.targetHwnd || Number(args.targetHwnd) === 0) {
        return await execNative("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), expectedHwnd: 0, dryRun: false }, { timeoutMs: cmdTimeout });
      }
      const { target } = await verifyForegroundTarget(args.targetHwnd, { signal });
      const result = await execNative("key_combo", { combo, ...(durationMs > 0 ? { durationMs } : {}), expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: cmdTimeout });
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
    return await withDesktopInputLock("linux_mouse", async () => {
      if (dryRun) {
        return await execNative("mouse", { x, y, action, ...extraArgs, dryRun: true }, { timeoutMs: 6000 });
      }
      if (!args.targetHwnd || Number(args.targetHwnd) === 0) {
        return await execNative("mouse", { x, y, action, ...extraArgs, expectedHwnd: 0, dryRun: false }, { timeoutMs: cmdTimeout });
      }
      const { target } = await verifyForegroundTarget(args.targetHwnd, { signal });
      const result = await execNative("mouse", { x, y, action, ...extraArgs, expectedHwnd: target.hwnd, dryRun: false }, { timeoutMs: cmdTimeout });
      return { ...result, target: { hwnd: target.hwnd, title: target.title, processPath: target.processPath } };
    });
  }
  throw new Error("Unsupported Linux desktop command: " + command);
}

export async function runNativeLinuxPerceive(mode = "metrics", targetPath = "", options = {}) {
  const signal = options?.signal || null;
  if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("Native perceive aborted."));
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
  if (mode === "clipboard") {
    const readers = [
      ["wl-paste", ["--no-newline"]],
      ["xclip", ["-selection", "clipboard", "-o"]],
      ["xsel", ["--clipboard", "--output"]]
    ];
    for (const [exe, args] of readers) {
      if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("Clipboard read aborted."));
      try {
        const res = await runBinary(exe, args, { timeoutMs: 3000, signal });
        if (res.code === 0) return { ok: true, backend: exe, text: String(res.stdout || "") };
      } catch (e) {
        if (signal?.aborted) throw e;
      }
    }
    return { ok: false, error: "Clipboard read failed: no working clipboard backend (wl-paste/xclip/xsel) found." };
  }
  if (mode === "benchmark-input") {
    try {
      const res = await runBinary(LINUX_AGENT_EXE, ["benchmark-input"], { timeoutMs: 12000, signal });
      if (res.code !== 0 || !res.stdout) return { ok: false, built: getNativeAgentStatus().executableExists, error: res.stderr || "benchmark-input failed" };
      return { built: true, ...JSON.parse(res.stdout) };
    } catch (err) {
      if (signal?.aborted) throw err;
      return { ok: false, built: getNativeAgentStatus().executableExists, error: err.message };
    }
  }
  const selected = map[mode];
  if (!selected) throw new Error("Unsupported native perceive mode: " + mode);
  try {
    return { built: true, ...await runNativeAgentCommand(selected[0], selected[1], { timeoutMs: 12000, signal }) };
  } catch (err) {
    if (signal?.aborted) throw err;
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
