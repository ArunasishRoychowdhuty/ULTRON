import { appendAuditEntry } from "../../../../core/memory/memory-db.mjs";
import { executeTool } from "../../../../core/tools/tools.mjs";
import { runNativeWindowsPerceive } from "../../../../core/tools/native-and-agy.mjs";
import { runNativeAgentCommand } from "../../../../core/desktop/native-client.mjs";
import { isBrowserOpen } from "../../../../core/tools/browser-automation.mjs";
import { send, bodyJson, safeString, requireKillSwitchOff } from "../http-utils.mjs";

export async function handleComputerRoutes(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/computer/uia") {
    const input = await bodyJson(req);
    const mode = safeString(input.mode || "tree", 32);
    if (mode === "tree") {
      send(res, 200, await executeTool("windows_uia_tree", {
        hwnd: Number(input.hwnd) || 0,
        maxDepth: Number(input.maxDepth) || 3,
        maxNodes: Number(input.maxNodes) || 60
      }));
      return true;
    }
    if (mode === "read_text") {
      send(res, 200, await executeTool("windows_uia_read_text", {
        hwnd: Number(input.hwnd) || 0,
        target: safeString(input.target, 200),
        maxChars: Number(input.maxChars) || 4000
      }));
      return true;
    }
    if (mode === "action") {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; UIA actions are blocked."))) return true;
      send(res, 200, await executeTool("windows_uia_action", {
        targetHwnd: Number(input.hwnd || input.targetHwnd) || 0,
        target: safeString(input.target, 200),
        action: safeString(input.action || "auto", 32),
        value: safeString(input.value, 2000),
        purpose: safeString(input.purpose, 200) || "Owner Control Center UIA action",
        dryRun: Boolean(input.dryRun)
      }));
      return true;
    }
    send(res, 400, { error: "Unsupported UIA mode. Use tree, read_text, or action." });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/capture") {
    const input = await bodyJson(req);
    send(res, 200, await executeTool("windows_screen_capture", input.hwnd ? { hwnd: Number(input.hwnd) } : {}));
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/computer/windows") {
    const [metrics, power, windows] = await Promise.all([
      runNativeWindowsPerceive("metrics").catch(e => ({ ok: false, error: e.message })),
      runNativeWindowsPerceive("power").catch(e => ({ ok: false, error: e.message })),
      runNativeWindowsPerceive("windows").catch(e => ({ ok: false, error: e.message }))
    ]);
    send(res, 200, {
      ok: true,
      metrics,
      power,
      windows: Array.isArray(windows.windows) ? windows.windows : [],
      windowsResult: windows,
      browserOpen: isBrowserOpen()
    });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/window") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; window actions are blocked."))) return true;
    const input = await bodyJson(req);
    const action = safeString(input.action, 32);
    const hwnd = input.hwnd !== undefined ? Number(input.hwnd) : 0;
    const title = safeString(input.title, 160);
    if (action === "focus") {
      const result = await executeTool("windows_focus", { ...(hwnd ? { hwnd } : {}), ...(title ? { title } : {}) });
      appendAuditEntry({ trustTier: "L2", action: "control_center_window_focus", actor: "owner", detail: { hwnd, title } });
      send(res, 200, result);
      return true;
    }
    if (["minimize", "maximize", "restore", "move_resize"].includes(action)) {
      const result = await executeTool("windows_manage_window", {
        hwnd,
        action,
        ...(action === "move_resize" ? { x: Number(input.x), y: Number(input.y), width: Number(input.width), height: Number(input.height) } : {}),
        purpose: safeString(input.purpose, 200) || `Owner Control Center ${action} window`
      });
      appendAuditEntry({ trustTier: "L2", action: `control_center_window_${action}`, actor: "owner", detail: { hwnd } });
      send(res, 200, result);
      return true;
    }
    if (action === "close_safe") {
      if ((!Number.isSafeInteger(hwnd) || hwnd <= 0) && !title) {
        send(res, 400, { error: "A valid hwnd or title is required for close_safe." });
        return true;
      }
      const result = await runNativeAgentCommand("window_close_safe", { hwnd, title, force: false, dryRun: Boolean(input.dryRun) }, { timeoutMs: 6000 });
      appendAuditEntry({ trustTier: "L2", action: "control_center_window_close_safe", actor: "owner", detail: { hwnd, title, dryRun: Boolean(input.dryRun) } });
      send(res, 200, result);
      return true;
    }
    send(res, 400, { error: "Unsupported window action." });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/browser") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; browser actions are blocked."))) return true;
    const input = await bodyJson(req);
    const action = safeString(input.action, 32);
    const allowed = new Set(["open", "navigate", "snapshot", "click", "type", "screenshot", "eval", "close"]);
    if (!allowed.has(action)) {
      send(res, 400, { error: "Unsupported browser action." });
      return true;
    }
    const args = input.args && typeof input.args === "object" ? input.args : {};
    send(res, 200, await executeTool(`browser_${action}`, args));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/launch") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; application launches are blocked."))) return true;
    const input = await bodyJson(req);
    send(res, 200, await executeTool("launch_app", { app: safeString(input.app, 30) }));
    return true;
  }
  return false;
}
