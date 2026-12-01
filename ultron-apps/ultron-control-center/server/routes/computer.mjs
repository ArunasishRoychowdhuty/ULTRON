import fs from "node:fs/promises";
import path from "node:path";
import { appendAuditEntry } from "../../../../ultron-core/ultron-memory/memory-db.mjs";
import { APP_ROOT } from "../../../../ultron-core/ultron-memory/store.mjs";
import { executeTool, resolveSafeEditorFile } from "../../../../ultron-core/ultron-tools/tools.mjs";
import { findLightweightEditor } from "../../../../ultron-core/ultron-app-adapters/adapters.mjs";
import { runNativeWindowsPerceive, verifyVisibleTarget } from "../../../../ultron-core/ultron-tools/native-and-agy.mjs";
import { runNativeAgentCommand, withDesktopInputLock } from "../../../../ultron-core/ultron-desktop/native-client.mjs";
import { isBrowserOpen } from "../../../../ultron-core/ultron-tools/browser-automation.mjs";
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
      if (!Number.isSafeInteger(hwnd) || hwnd <= 0) {
        send(res, 400, { error: "A valid hwnd is required for close_safe." });
        return true;
      }
      await verifyVisibleTarget(hwnd);
      const result = await withDesktopInputLock(() =>
        runNativeAgentCommand("window_close_safe", { hwnd, force: false, dryRun: Boolean(input.dryRun) }, { timeoutMs: 6000 })
      );
      appendAuditEntry({ trustTier: "L2", action: "control_center_window_close_safe", actor: "owner", detail: { hwnd, dryRun: Boolean(input.dryRun) } });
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
    send(res, 200, await executeTool("launch_app", { app: safeString(input.app, 160) }));
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/computer/config-files") {
    const candidates = [
      "AGENT_MEMORY.md",
      "MEMORY.md",
      "ARCHITECTURE.md",
      "ultron-workspaces/projects/AGENTS.md",
      "ultron-core/ultron-orchestrator/agents.mjs",
      "ultron-engines/ultron-code-engine/bridge.mjs",
      "ultron-core/ultron-tools/tools.mjs",
      "ultron-core/ultron-app-adapters/adapters.mjs",
      "ultron-skills/core/README.md",
      "ultron-skills/coding/README.md",
      "ultron-skills/system/README.md",
      "ultron-skills/engineering/SKILL.md",
      "ultron-config/README.md"
    ];
    const files = [];
    for (const rel of candidates) {
      try {
        const { target } = await resolveSafeEditorFile(rel);
        const st = await fs.stat(target);
        files.push({ file: rel, size: st.size });
      } catch {}
    }
    send(res, 200, { ok: true, editor: path.basename(findLightweightEditor()), files });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/computer/read-config-file") {
    const rel = safeString(url.searchParams.get("file"), 260);
    let target;
    try {
      ({ target } = await resolveSafeEditorFile(rel));
    } catch (err) {
      const code = err?.code === "ENOENT" ? 404 : 400;
      send(res, code, { error: err.message });
      return true;
    }
    const stat = await fs.stat(target);
    if (stat.size > 150000) {
      send(res, 413, { error: "File too large for quick viewer; open in Notepad++ instead." });
      return true;
    }
    const content = await fs.readFile(target, "utf8");
    send(res, 200, { ok: true, file: rel, content });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/open-editor") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; editor launch is blocked."))) return true;
    const input = await bodyJson(req);
    send(res, 200, await executeTool("open_in_editor", { file: safeString(input.file, 260) }));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/escalate") {
    const input = await bodyJson(req);
    send(res, 200, await executeTool("escalate_capability_gap", {
      topic: safeString(input.topic, 200) || "ULTRON Capability Gap",
      question: safeString(input.question, 2500),
      context: safeString(input.context, 4000),
      openInEditor: input.openInEditor !== false
    }));
    return true;
  }
  return false;
}
