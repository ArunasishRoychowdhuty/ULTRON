import { APP_ADAPTERS } from "./adapters.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";
import { runWindowsDesktopCommand, verifyVisibleTarget } from "../ultron-tools/native-and-agy.mjs";

const ACTIONS = new Set([
  "inspect", "uia_tree", "read_text", "capture",
  "focus", "minimize", "maximize", "restore",
  "uia_action", "type_text", "key_combo", "mouse"
]);
const UIA_ACTIONS = new Set(["auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"]);
const MOUSE_ACTIONS = new Set(["move", "click", "left_click", "double_click", "right_click", "scroll_up", "scroll_down", "drag", "hold"]);
const KEY_COMBOS = new Set([
  "CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+Y", "CTRL+F",
  "CTRL+L", "CTRL+N", "CTRL+O", "CTRL+TAB", "CTRL+SHIFT+TAB", "SHIFT+TAB",
  "CTRL+HOME", "CTRL+END", "CTRL+UP", "CTRL+DOWN", "ALT+LEFT", "ALT+RIGHT",
  "ALT+TAB", "TAB", "ESC", "SPACE", "W", "A", "S", "D",
  "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END", "PAGEUP", "PAGEDOWN", "F5"
]);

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
  if (targetHwnd !== 0 && (!Number.isSafeInteger(targetHwnd) || targetHwnd <= 0)) {
    throw new Error("targetHwnd must be a positive safe integer from windows_list.");
  }
  if (!targetHwnd && !app) throw new Error("Provide targetHwnd or a registered app identifier.");
  if (app && !Object.hasOwn(APP_ADAPTERS, app)) {
    throw new Error("Unknown app identifier. Use list_app_adapters or provide a verified targetHwnd.");
  }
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
    if (!text || text.length > 1200) throw new Error("text must contain 1-1200 characters.");
  }
  if (action === "key_combo") {
    const combo = cleanText(input.combo, 32).toUpperCase().replace(/\s+/g, "");
    if (!KEY_COMBOS.has(combo)) throw new Error("Key combination is not in the safe desktop allowlist.");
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
  if (["focus", "minimize", "maximize", "restore", "uia_action", "type_text", "key_combo", "mouse"].includes(action)) {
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
    endX: Number(input.endX),
    endY: Number(input.endY),
    steps: Math.max(2, Math.min(Number(input.steps) || 8, 20)),
    durationMs: Math.max(50, Math.min(Number(input.durationMs) || 300, 4000)),
    dryRun: Boolean(input.dryRun),
    verifyAfter: input.verifyAfter !== false
  };
}

function matchProfile(windowRow, profile) {
  const image = String(windowRow.processPath || "").split(/[\\/]/).pop().toLowerCase();
  const allowed = (profile.processMatches || []).map(x => String(x).toLowerCase());
  return allowed.includes(image);
}

async function resolveTargetWindow(request) {
  const listed = await runWindowsDesktopCommand("windows");
  const windows = Array.isArray(listed?.windows) ? listed.windows : [];
  if (!listed?.ok || !windows.length) {
    return { ok: false, error: listed?.error || "No visible titled application windows were returned.", windows: [] };
  }

  let candidates = windows;
  if (request.targetHwnd) {
    candidates = windows.filter(w => Number(w.hwnd) === request.targetHwnd);
    if (request.app) {
      candidates = candidates.filter(w => matchProfile(w, APP_ADAPTERS[request.app]));
    }
  } else {
    const profile = APP_ADAPTERS[request.app];
    candidates = windows.filter(w => matchProfile(w, profile));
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
    runWindowsDesktopCommand("windows").catch(error => ({ ok: false, error: error.message, windows: [] })),
    runWindowsDesktopCommand("metrics").catch(error => ({ ok: false, error: error.message }))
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

/**
 * Universal 2D Windows GUI controller. It resolves a single visible target and delegates
 * to the existing bounded UIA/Win32 adapters; it does not invent clicks or bypass app APIs.
 */
export async function runDesktopAppControl(input = {}) {
  const request = validateDesktopAppControlRequest(input);
  const resolved = await resolveTargetWindow(request);
  if (!resolved.ok) return resolved;
  const target = resolved.target;
  const hwnd = Number(target.hwnd);

  if (request.action === "inspect" || request.action === "uia_tree") {
    const tree = await runWindowsDesktopCommand("uia_tree", {
      hwnd, maxDepth: request.maxDepth, maxNodes: request.maxNodes
    });
    const capture = request.includeCapture
      ? await runWindowsDesktopCommand("screen_grab", { hwnd }).catch(error => ({ ok: false, error: error.message }))
      : null;
    return {
      ok: Boolean(tree?.ok),
      action: request.action,
      target: { hwnd, pid: target.pid, title: target.title, processPath: target.processPath, bounds: target.bounds },
      uiaTree: tree,
      capture
    };
  }

  if (request.action === "read_text") {
    const readback = await runWindowsDesktopCommand("uia_read_text", {
      hwnd,
      target: request.element,
      maxChars: request.maxChars
    });
    return { ...readback, action: request.action, targetWindow: { hwnd, title: target.title, processPath: target.processPath } };
  }

  if (request.action === "capture") {
    const capture = await runWindowsDesktopCommand("screen_grab", { hwnd });
    return { ...capture, action: request.action, targetWindow: { hwnd, title: target.title, processPath: target.processPath } };
  }

  let result;
  if (request.action === "focus") {
    result = await runWindowsDesktopCommand("focus", { hwnd });
  } else if (["minimize", "maximize", "restore"].includes(request.action)) {
    result = await runWindowsDesktopCommand("manage_window", {
      hwnd, action: request.action, purpose: request.purpose
    });
  } else if (request.action === "uia_action") {
    await verifyVisibleTarget(hwnd);
    result = await runWindowsDesktopCommand("uia_action", {
      targetHwnd: hwnd,
      target: request.element,
      action: request.uiaAction,
      value: request.value,
      purpose: request.purpose,
      dryRun: request.dryRun
    });
  } else if (request.action === "type_text") {
    result = await runWindowsDesktopCommand("type_text", {
      targetHwnd: hwnd, text: request.text, purpose: request.purpose, dryRun: request.dryRun
    });
  } else if (request.action === "key_combo") {
    result = await runWindowsDesktopCommand("key_combo", {
      targetHwnd: hwnd, combo: request.combo, purpose: request.purpose,
      durationMs: request.durationMs, dryRun: request.dryRun
    });
  } else if (request.action === "mouse") {
    result = await runWindowsDesktopCommand("mouse", {
      targetHwnd: hwnd, x: request.x, y: request.y,
      endX: request.endX, endY: request.endY, steps: request.steps,
      durationMs: request.durationMs, action: request.mouseAction,
      purpose: request.purpose, dryRun: request.dryRun
    });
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
    const readback = await runWindowsDesktopCommand("uia_read_text", {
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
  return {
    ...result,
    action: request.action,
    targetWindow: { hwnd, pid: target.pid, title: target.title, processPath: target.processPath },
    postcheck,
    effectVerification,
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
