import { APP_ADAPTERS } from "./adapters.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { getExecutionModeSync } from "../../Ultrons.Security/policy/mode-store.mjs";
import { runLinuxDesktopCommand, verifyVisibleTarget } from "../tools/native-and-agy.mjs";
import { isAllowedKeyCombo as isAllowedInputKeyCombo } from "../tools/input-policy.mjs";

const ACTIONS = new Set([
  "inspect", "uia_tree", "read_text", "capture",
  "focus", "minimize", "maximize", "restore", "move_resize", "tile", "workspace", "close_safe",
  "uia_action", "type_text", "key_combo", "mouse"
]);
const TILE_MODES = new Set([
  "left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "center", "maximize", "restore"
]);
const UIA_ACTIONS = new Set(["auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"]);
const MOUSE_ACTIONS = new Set(["move", "click", "left_click", "double_click", "right_click", "scroll_up", "scroll_down", "drag", "hold"]);
function isAllowedKeyCombo(combo) {
  return isAllowedInputKeyCombo(combo, getExecutionModeSync());
}

function cleanText(value, max = 200) {
  return String(value ?? "").trim().slice(0, max);
}

export function validateDesktopAppControlRequest(input = {}) {
  const action = cleanText(input.action, 40).toLowerCase();
  const app = cleanText(input.app, 80).toLowerCase();
  const titleContains = cleanText(input.titleContains, 160);
  const targetHwnd = input.targetHwnd === undefined || input.targetHwnd === null || input.targetHwnd === ""
    ? 0
    : Number(input.targetHwnd);

  if (!ACTIONS.has(action)) throw new Error("Unsupported desktop app-control action: " + action);
  const workspaceAction = cleanText(input.workspaceAction || (action === "workspace" ? "list" : ""), 32).toLowerCase();
  if (targetHwnd !== 0 && (!Number.isSafeInteger(targetHwnd) || targetHwnd <= 0)) {
    throw new Error("targetHwnd must be a positive safe integer from linux_windows.");
  }
  if (!targetHwnd && !app && !titleContains && !(action === "workspace" && ["list", "switch"].includes(workspaceAction))) {
    throw new Error("Provide targetHwnd, app name, or titleContains.");
  }
  // Upgrade 3: Universal Dynamic App Control — any installed/running app name is accepted
  // and dynamically matched against visible windows if not in APP_ADAPTERS.
  if (action === "uia_action") {
    const element = cleanText(input.element, 200);
    const uiaAction = cleanText(input.uiaAction || "auto", 32).toLowerCase();
    if (!element) throw new Error("element is required for uia_action.");
    if (!UIA_ACTIONS.has(uiaAction)) throw new Error("Unsupported UIA action: " + uiaAction);
    if (uiaAction === "set_text" && String(input.value ?? "").length > 2000) {
      throw new Error("UIA value exceeds 2000 characters.");
    }
  }
  if (action === "type_text") {
    const text = String(input.text ?? "");
    const maxLen = getExecutionModeSync() === "autonomous" ? 4000 : 1200;
    if (!text || text.length > maxLen) throw new Error(`text must contain 1-${maxLen} characters.`);
  }
  if (action === "key_combo") {
    const combo = cleanText(input.combo, 32).toUpperCase().replace(/\s+/g, "");
    if (!isAllowedKeyCombo(combo)) throw new Error("Key combination is not in the safe desktop allowlist.");
  }
  if (action === "mouse") {
    const mouseAction = cleanText(input.mouseAction || "click", 32).toLowerCase();
    const x = Number(input.x);
    const y = Number(input.y);
    if (!MOUSE_ACTIONS.has(mouseAction)) throw new Error("Unsupported mouse action: " + mouseAction);
    if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error("Integer x and y coordinates are required.");
    if (mouseAction === "drag" && (!Number.isInteger(Number(input.endX)) || !Number.isInteger(Number(input.endY)))) {
      throw new Error("Drag requires integer endX and endY coordinates.");
    }
  }
  if (action === "tile") {
    const tileMode = cleanText(input.tileMode || input.mode || "left", 24).toLowerCase();
    if (!TILE_MODES.has(tileMode)) throw new Error("Unsupported tileMode: " + tileMode);
  }
  if (["focus", "minimize", "maximize", "restore", "move_resize", "tile", "workspace", "close_safe", "uia_action", "type_text", "key_combo", "mouse"].includes(action)) {
    const purpose = cleanText(input.purpose, 300);
    if (purpose.length < 8) throw new Error("A clear action purpose (8-300 characters) is required.");
  }

  return {
    action,
    app,
    targetHwnd,
    titleContains,
    purpose: cleanText(input.purpose, 300),
    maxDepth: Math.max(1, Math.min(Number(input.maxDepth) || 3, 4)),
    maxNodes: Math.max(1, Math.min(Number(input.maxNodes) || 80, 120)),
    maxChars: Math.max(1, Math.min(Number(input.maxChars) || 4000, 20000)),
    includeCapture: Boolean(input.includeCapture),
    element: cleanText(input.element, 200),
    verifyElement: cleanText(input.verifyElement, 200),
    uiaAction: cleanText(input.uiaAction || "auto", 32).toLowerCase(),
    value: String(input.value ?? ""),
    text: String(input.text ?? ""),
    combo: cleanText(input.combo, 32).toUpperCase().replace(/\s+/g, ""),
    mouseAction: cleanText(input.mouseAction || "click", 32).toLowerCase(),
    x: Number(input.x),
    y: Number(input.y),
    width: Number(input.width),
    height: Number(input.height),
    endX: Number(input.endX),
    endY: Number(input.endY),
    steps: Math.max(2, Math.min(Number(input.steps) || 8, 20)),
    durationMs: Math.max(50, Math.min(Number(input.durationMs) || 300, 4000)),
    dryRun: Boolean(input.dryRun),
    verifyAfter: input.verifyAfter === true,
    screenshotFallback: input.screenshotFallback !== false,
    tileMode: cleanText(input.tileMode || input.mode || "left", 24).toLowerCase(),
    workspaceAction,
    workspaceIndex: Number.isFinite(Number(input.workspaceIndex)) ? Math.max(0, Math.round(Number(input.workspaceIndex))) : 0
  };
}

function matchProfile(windowRow, profile) {
  const image = String(windowRow.processPath || "").split(/[\\/]/).pop().toLowerCase();
  const allowed = (profile.processMatches || []).map(x => String(x).toLowerCase());
  return allowed.includes(image);
}

function matchDynamicApp(windowRow, appName) {
  const needle = String(appName || "").trim().toLowerCase();
  if (!needle) return true;
  const image = String(windowRow.processPath || "").split(/[\\/]/).pop().toLowerCase();
  const title = String(windowRow.title || "").toLowerCase();
  const appId = String(windowRow.appName || windowRow.wmClass || "").toLowerCase();
  return image.includes(needle) || title.includes(needle) || appId.includes(needle);
}

async function resolveTargetWindow(request) {
  const listed = await runLinuxDesktopCommand("windows");
  const windows = Array.isArray(listed?.windows) ? listed.windows : [];
  if (!listed?.ok || !windows.length) {
    return { ok: false, error: listed?.error || "No visible titled application windows were returned.", windows: [] };
  }

  let candidates = windows;
  if (request.targetHwnd) {
    candidates = windows.filter(w => Number(w.hwnd) === request.targetHwnd);
    if (request.app) {
      const profile = APP_ADAPTERS[request.app];
      candidates = candidates.filter(w => profile ? matchProfile(w, profile) : matchDynamicApp(w, request.app));
    }
  } else if (request.app) {
    const profile = APP_ADAPTERS[request.app];
    candidates = windows.filter(w => profile ? matchProfile(w, profile) : matchDynamicApp(w, request.app));
  }
  if (request.titleContains) {
    const titleNeedle = request.titleContains.toLowerCase();
    candidates = candidates.filter(w => String(w.title || "").toLowerCase().includes(titleNeedle));
  }

  if (!candidates.length) {
    return {
      ok: false,
      error: request.targetHwnd
        ? "targetHwnd is not in the current visible-window inventory."
        : "No visible window matched app '" + request.app + "'" + (request.titleContains ? " and title '" + request.titleContains + "'" : "") + ".",
      windows: []
    };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      error: "More than one window matched. Supply targetHwnd or a more specific titleContains; ULTRON will not guess.",
      ambiguous: true,
      candidates: candidates.slice(0, 12).map(w => ({ hwnd: w.hwnd, title: w.title, processPath: w.processPath, minimized: w.minimized }))
    };
  }

  const target = candidates[0];
  if (target.minimized && !["restore", "minimize", "maximize"].includes(request.action)) {
    return { ok: false, error: "Target window is minimized. Restore it before inspection or interaction.", target };
  }
  return { ok: true, target };
}

async function postActionWindowCheck(hwnd) {
  const [listed, metrics] = await Promise.all([
    runLinuxDesktopCommand("windows").catch(error => ({ ok: false, error: error.message, windows: [] })),
    runLinuxDesktopCommand("metrics").catch(error => ({ ok: false, error: error.message }))
  ]);
  const after = (listed.windows || []).find(w => Number(w.hwnd) === Number(hwnd)) || null;
  return {
    sampled: Boolean(listed.ok && metrics),
    targetStillVisible: Boolean(after),
    targetMinimized: Boolean(after?.minimized),
    foregroundHwnd: Number(metrics?.foregroundHwnd || 0),
    targetIsForeground: Number(metrics?.foregroundHwnd || 0) === Number(hwnd),
    targetAfter: after
  };
}

async function captureFallbackScreenshot(hwnd = 0, reason = "") {
  let grab = hwnd > 0
    ? await runLinuxDesktopCommand("screen_grab", { hwnd }).catch(error => ({ ok: false, error: error.message }))
    : null;
  if (!grab?.ok) {
    grab = await runLinuxDesktopCommand("screen_grab", { hwnd: 0 }).catch(error => ({ ok: false, error: error.message }));
  }
  return {
    captured: Boolean(grab?.ok),
    reason,
    backend: grab?.backend || "",
    outputPath: grab?.outputPath || "",
    width: Number(grab?.width || 0),
    height: Number(grab?.height || 0),
    ...(!grab?.ok && grab?.error ? { error: grab.error } : {})
  };
}

/**
 * Universal 2D Linux GUI controller. It resolves a single visible target and delegates
 * to bounded Compositor/AT-SPI2/GStreamer/PipeWire native adapters, falling back to
 * compositor/portal screenshots whenever Tier 1 inspection or mutation yields no delta.
 */
export async function runDesktopAppControl(input = {}) {
  const request = validateDesktopAppControlRequest(input);
  if (request.action === "workspace" && ["list", "switch"].includes(request.workspaceAction)) {
    if (request.workspaceAction === "list") {
      return await runLinuxDesktopCommand("workspaces");
    }
    return await runLinuxDesktopCommand("workspace_switch", { index: request.workspaceIndex });
  }

  const resolved = await resolveTargetWindow(request);
  if (!resolved.ok) {
    if (!request.dryRun && request.screenshotFallback) {
      resolved.fallbackScreenshot = await captureFallbackScreenshot(0, "window_lookup_failed");
    }
    return resolved;
  }
  const target = resolved.target;
  const hwnd = Number(target.hwnd);

  if (request.action === "inspect" || request.action === "uia_tree") {
    const tree = await runLinuxDesktopCommand("uia_tree", {
      hwnd, maxDepth: request.maxDepth, maxNodes: request.maxNodes
    });
    const treeEmpty = !tree?.ok || !Array.isArray(tree.nodes) || tree.nodes.length === 0;
    const capture = (request.includeCapture || (treeEmpty && !request.dryRun && request.screenshotFallback))
      ? await runLinuxDesktopCommand("screen_grab", { hwnd }).catch(error => ({ ok: false, error: error.message }))
      : null;
    return {
      ok: Boolean(tree?.ok),
      action: request.action,
      target: { hwnd, pid: target.pid, title: target.title, processPath: target.processPath, bounds: target.bounds },
      uiaTree: tree,
      capture,
      ...(treeEmpty && capture ? { fallbackScreenshot: capture } : {})
    };
  }

  if (request.action === "read_text") {
    const readback = await runLinuxDesktopCommand("uia_read_text", {
      hwnd,
      target: request.element,
      maxChars: request.maxChars
    });
    return { ...readback, action: request.action, targetWindow: { hwnd, title: target.title, processPath: target.processPath } };
  }

  if (request.action === "capture") {
    const capture = await runLinuxDesktopCommand("screen_grab", { hwnd });
    return { ...capture, action: request.action, targetWindow: { hwnd, title: target.title, processPath: target.processPath } };
  }

  // Upgrade 7: Capture lightweight pre-action UI fingerprint for closed-loop delta verification
  const isMutating = !request.dryRun && ["focus", "minimize", "maximize", "restore", "move_resize", "tile", "workspace", "close_safe", "uia_action", "type_text", "key_combo", "mouse"].includes(request.action);
  let preState = null;
  if (isMutating && request.verifyAfter) {
    const [preWin, preTree] = await Promise.all([
      postActionWindowCheck(hwnd).catch(() => null),
      ["uia_action", "type_text", "key_combo", "mouse"].includes(request.action)
        ? runLinuxDesktopCommand("uia_tree", { hwnd, maxDepth: 2, maxNodes: 30 }).catch(() => null)
        : Promise.resolve(null)
    ]);
    preState = {
      foregroundHwnd: preWin?.foregroundHwnd || 0,
      minimized: Boolean(preWin?.targetMinimized),
      bounds: JSON.stringify(preWin?.targetAfter?.bounds || {}),
      title: String(preWin?.targetAfter?.title || ""),
      uiSignature: preTree?.ok ? JSON.stringify(preTree.nodes || preTree.tree || []).slice(0, 4000) : ""
    };
  }

  let result;
  if (request.action === "focus") {
    result = await runLinuxDesktopCommand("focus", { hwnd, screenshotFallback: false });
  } else if (request.action === "move_resize") {
    result = await runLinuxDesktopCommand("manage_window", {
      hwnd, action: "move_resize", x: request.x, y: request.y, width: request.width, height: request.height,
      purpose: request.purpose, dryRun: request.dryRun, screenshotFallback: false
    });
  } else if (request.action === "tile") {
    result = await runLinuxDesktopCommand("manage_window", {
      hwnd, action: "tile", mode: request.tileMode,
      purpose: request.purpose, dryRun: request.dryRun, screenshotFallback: false
    });
  } else if (request.action === "workspace") {
    result = await runLinuxDesktopCommand("workspace_move_window", {
      hwnd, index: request.workspaceIndex
    });
  } else if (["minimize", "maximize", "restore", "close_safe"].includes(request.action)) {
    result = await runLinuxDesktopCommand("manage_window", {
      hwnd, action: request.action, purpose: request.purpose, screenshotFallback: false
    });
  } else if (request.action === "uia_action") {
    await verifyVisibleTarget(hwnd);
    result = await runLinuxDesktopCommand("uia_action", {
      targetHwnd: hwnd,
      target: request.element,
      action: request.uiaAction,
      value: request.value,
      purpose: request.purpose,
      dryRun: request.dryRun
    });
  } else if (request.action === "type_text") {
    result = await runLinuxDesktopCommand("type_text", {
      targetHwnd: hwnd, text: request.text, purpose: request.purpose, dryRun: request.dryRun
    });
  } else if (request.action === "key_combo") {
    result = await runLinuxDesktopCommand("key_combo", {
      targetHwnd: hwnd, combo: request.combo, purpose: request.purpose,
      durationMs: request.durationMs, dryRun: request.dryRun
    });
  } else if (request.action === "mouse") {
    result = await runLinuxDesktopCommand("mouse", {
      targetHwnd: hwnd, x: request.x, y: request.y,
      endX: request.endX, endY: request.endY, steps: request.steps,
      durationMs: request.durationMs, action: request.mouseAction,
      purpose: request.purpose, dryRun: request.dryRun
    });
  }
  if (isMutating) {
    void import("../desktop/native-client.mjs").then(m => m.invalidateOsSnapshotCache?.()).catch(() => {});
  }

  const postcheck = request.verifyAfter ? await postActionWindowCheck(hwnd) : null;
  let effectVerification = { attempted: false, verified: false, reason: "No specific postcondition was supplied." };
  const verificationTarget = request.action === "uia_action" && request.uiaAction === "set_text"
    ? request.element
    : request.verifyElement;
  const expectedText = request.action === "uia_action" && request.uiaAction === "set_text"
    ? request.value
    : request.action === "type_text" && request.verifyElement
      ? request.text
      : "";
  if (request.dryRun) {
    effectVerification = { attempted: false, verified: false, reason: "Dry run did not mutate the target UI." };
  } else if (result?.ok && verificationTarget && expectedText) {
    const readback = await runLinuxDesktopCommand("uia_read_text", {
      hwnd, target: verificationTarget, maxChars: 20000
    }).catch(error => ({ ok: false, error: error.message }));
    const actualText = String(readback?.text || "");
    effectVerification = {
      attempted: true,
      verified: Boolean(readback?.ok && actualText.includes(expectedText)),
      target: verificationTarget,
      readbackOk: Boolean(readback?.ok),
      error: readback?.error || "",
      expectedLength: expectedText.length,
      actualLength: actualText.length
    };
  }
  appendAuditEntry({
    trustTier: "L2",
    action: "desktop_app_control",
    actor: "ultron",
    detail: {
      app: request.app || "hwnd-targeted",
      hwnd,
      action: request.action,
      ok: Boolean(result?.ok),
      postcheckSampled: Boolean(postcheck?.sampled),
      effectVerified: Boolean(effectVerification.verified)
    }
  });
  // Upgrade 7: Compute Closed-Loop State Delta (Act -> Observe -> Verify)
  let stateDelta = null;
  if (preState && postcheck?.sampled) {
    let postUiSig = "";
    if (["uia_action", "type_text", "key_combo", "mouse"].includes(request.action)) {
      const postTree = await runLinuxDesktopCommand("uia_tree", { hwnd, maxDepth: 2, maxNodes: 30 }).catch(() => null);
      postUiSig = postTree?.ok ? JSON.stringify(postTree.nodes || postTree.tree || []).slice(0, 4000) : "";
    }
    const postBounds = JSON.stringify(postcheck.targetAfter?.bounds || {});
    const postTitle = String(postcheck.targetAfter?.title || "");
    const foregroundChanged = preState.foregroundHwnd !== postcheck.foregroundHwnd;
    const minimizedChanged = preState.minimized !== Boolean(postcheck.targetMinimized);
    const boundsChanged = preState.bounds !== postBounds;
    const titleChanged = preState.title !== postTitle;
    const uiTreeChanged = Boolean(preState.uiSignature && postUiSig && preState.uiSignature !== postUiSig);
    const closed = request.action === "close_safe" && !postcheck.targetStillVisible;
    const stateChanged = Boolean(foregroundChanged || minimizedChanged || boundsChanged || titleChanged || uiTreeChanged || closed);
    stateDelta = {
      stateChanged,
      foregroundChanged,
      minimizedChanged,
      boundsChanged,
      titleChanged,
      uiTreeChanged,
      windowClosed: closed,
      retryRecommended: Boolean(result?.ok && !stateChanged && !effectVerification.verified),
      suggestedFallback: !stateChanged
        ? (request.action === "uia_action"
            ? "No UI state delta detected. Retry with keyboard shortcut (key_combo) or capture screenshot and click directly via kernel mouse."
            : "No UI state delta detected. Capture a fresh screenshot to visually verify target coordinates or focus.")
        : ""
    };
    if (!effectVerification.attempted && stateChanged) {
      effectVerification = {
        attempted: true,
        verified: true,
        reason: "Closed-loop pre/post UI state delta confirmed observable change.",
        stateDelta
      };
    } else if (!effectVerification.attempted) {
      effectVerification = {
        ...effectVerification,
        stateDelta
      };
    }
  }

  let fallbackScreenshot = null;
  if (!request.dryRun && request.screenshotFallback) {
    const failed = result?.ok === false;
    const noDelta = Boolean(stateDelta && stateDelta.stateChanged === false && !effectVerification.verified);
    if (failed || noDelta) {
      fallbackScreenshot = result?.fallbackScreenshot?.captured
        ? result.fallbackScreenshot
        : await captureFallbackScreenshot(hwnd, failed ? "action_failed" : "zero_state_delta");
    }
  }

  return {
    ...result,
    action: request.action,
    targetWindow: { hwnd, pid: target.pid, title: target.title, processPath: target.processPath },
    postcheck,
    stateDelta,
    effectVerification,
    ...(fallbackScreenshot ? { fallbackScreenshot } : {}),
    commandAccepted: Boolean(result?.ok),
    verified: Boolean(effectVerification.verified),
    postcheckSampled: Boolean(postcheck?.sampled)
  };
}

export function listDesktopAppControlProfiles() {
  return Object.values(APP_ADAPTERS).map(({ id, displayName, processMatches, supportsUia }) => ({
    id, displayName, processMatches, supportsUia: Boolean(supportsUia),
    genericActions: ["inspect", "uia_tree", "read_text", "capture", "focus", "uia_action", "type_text", "key_combo", "mouse", "minimize", "maximize", "restore"]
  }));
}
