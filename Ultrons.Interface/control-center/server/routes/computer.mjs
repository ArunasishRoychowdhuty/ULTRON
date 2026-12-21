import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { issueApprovalToken } from "../../../../Ultrons.Memory/store/mode-policy.mjs";
import { evaluatePolicy } from "../../../../Ultrons.Security/policy/policy-engine.mjs";
import { appendAuditEntry } from "../../../../Ultrons.Memory/store/memory-db.mjs";
import { APP_ROOT } from "../../../../Ultrons.Memory/store/store.mjs";
import { executeTool, resolveSafeEditorFile } from "../../../../Ultrons.Execution/tools/tools.mjs";
import { findLightweightEditor } from "../../../../Ultrons.Execution/app-adapters/adapters.mjs";
import { runNativeLinuxPerceive, verifyVisibleTarget } from "../../../../Ultrons.Execution/tools/native-and-agy.mjs";
import { runNativeAgentCommand, withDesktopInputLock } from "../../../../Ultrons.Execution/desktop/native-client.mjs";
import { isBrowserOpen } from "../../../../Ultrons.Execution/tools/browser-automation.mjs";
import { send, bodyJson, safeString, requireKillSwitchOff } from "../http-utils.mjs";

export function ownerToolOptions(tool, args = {}) {
  const operationId = randomUUID();
  const issued = issueApprovalToken({
    tool,
    canonicalTool: tool,
    args,
    operationId,
    ownerIdentity: "owner"
  });
  return {
    approvalToken: issued.token,
    operationId,
    actorRole: "owner",
    ownerIdentity: "owner"
  };
}

export async function handleComputerRoutes(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/computer/uia") {
    const input = await bodyJson(req);
    const mode = safeString(input.mode || "tree", 32);
    if (mode === "tree") {
      send(res, 200, await executeTool("linux_uia_tree", {
        hwnd: Number(input.hwnd) || 0,
        maxDepth: Number(input.maxDepth) || 3,
        maxNodes: Number(input.maxNodes) || 60
      }));
      return true;
    }
    if (mode === "read_text") {
      send(res, 200, await executeTool("linux_uia_read_text", {
        hwnd: Number(input.hwnd) || 0,
        target: safeString(input.target, 200),
        maxChars: Number(input.maxChars) || 4000
      }));
      return true;
    }
    if (mode === "action") {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; UIA actions are blocked."))) return true;
      const toolArgs = {
        targetHwnd: Number(input.hwnd || input.targetHwnd) || 0,
        target: safeString(input.target, 200),
        action: safeString(input.action || "auto", 32),
        value: safeString(input.value, 2000),
        purpose: safeString(input.purpose, 200) || "Owner Control Center UIA action",
        dryRun: Boolean(input.dryRun)
      };
      send(res, 200, await executeTool("linux_uia_action", toolArgs, ownerToolOptions("linux_uia_action", toolArgs)));
      return true;
    }
    send(res, 400, { error: "Unsupported UIA mode. Use tree, read_text, or action." });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/capture") {
    const input = await bodyJson(req);
    send(res, 200, await executeTool("linux_screen_capture", input.hwnd ? { hwnd: Number(input.hwnd) } : {}));
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/computer/windows") {
    const [metrics, power, windows] = await Promise.all([
      runNativeLinuxPerceive("metrics").catch(e => ({ ok: false, error: e.message })),
      runNativeLinuxPerceive("power").catch(e => ({ ok: false, error: e.message })),
      runNativeLinuxPerceive("windows").catch(e => ({ ok: false, error: e.message }))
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
      const toolArgs = { ...(hwnd ? { hwnd } : {}), ...(title ? { title } : {}) };
      const result = await executeTool("linux_focus", toolArgs, ownerToolOptions("linux_focus", toolArgs));
      appendAuditEntry({ trustTier: "L2", action: "control_center_window_focus", actor: "owner", detail: { hwnd, title } });
      send(res, 200, result);
      return true;
    }
    if (["minimize", "maximize", "restore", "move_resize"].includes(action)) {
      const toolArgs = {
        hwnd,
        action,
        ...(action === "move_resize" ? { x: Number(input.x), y: Number(input.y), width: Number(input.width), height: Number(input.height) } : {}),
        purpose: safeString(input.purpose, 200) || `Owner Control Center ${action} window`
      };
      const result = await executeTool("linux_manage_window", toolArgs, ownerToolOptions("linux_manage_window", toolArgs));
      appendAuditEntry({ trustTier: "L2", action: `control_center_window_${action}`, actor: "owner", detail: { hwnd } });
      send(res, 200, result);
      return true;
    }
    if (action === "close_safe") {
      if (!Number.isSafeInteger(hwnd) || hwnd <= 0) {
        send(res, 400, { error: "A valid hwnd is required for close_safe." });
        return true;
      }
      const closeArgs = { hwnd, action: "close", force: false, dryRun: Boolean(input.dryRun) };
      const ownerOpts = ownerToolOptions("linux_manage_window", closeArgs);
      const policy = evaluatePolicy({
        toolName: "linux_manage_window",
        args: closeArgs,
        ...ownerOpts
      });
      if (!policy.allowed) {
        send(res, 403, { ok: false, error: policy.message, reason: policy.reason });
        return true;
      }
      await verifyVisibleTarget(hwnd);
      const result = await withDesktopInputLock(() =>
        runNativeAgentCommand("window_close_safe", { hwnd, force: false, dryRun: Boolean(input.dryRun) }, { timeoutMs: 6000 })
      );
      appendAuditEntry({ trustTier: policy.riskLevel, action: "control_center_window_close_safe", actor: "owner", detail: { hwnd, dryRun: Boolean(input.dryRun), operationId: ownerOpts.operationId } });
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
    const toolName = `browser_${action}`;
    send(res, 200, await executeTool(toolName, args, ownerToolOptions(toolName, args)));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/launch") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; application launches are blocked."))) return true;
    const input = await bodyJson(req);
    const toolArgs = { app: safeString(input.app, 160) };
    send(res, 200, await executeTool("launch_app", toolArgs, ownerToolOptions("launch_app", toolArgs)));
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/computer/config-files") {
    const candidates = [
      "Ultrons.Memory/AGENT_MEMORY.md",
      "Ultrons.Memory/MEMORY.md",
      "Ultrons.Architecture/ARCHITECTURE.md",
      "Ultrons.Runtime/workspaces/projects/AGENTS.md",
      "Ultrons.Brain/orchestrator/agents.mjs",
      "Ultrons.Execution/engines/code-engine/bridge.mjs",
      "Ultrons.Execution/tools/tools.mjs",
      "Ultrons.Execution/app-adapters/adapters.mjs",
      "Ultrons.Agents/skills/core/README.md",
      "Ultrons.Agents/skills/coding/README.md",
      "Ultrons.Agents/skills/system/README.md",
      "Ultrons.Agents/skills/engineering/SKILL.md",
      "Ultrons.Brain/config/README.md"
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
      send(res, 413, { error: "File too large for quick viewer; open in your text editor instead." });
      return true;
    }
    const content = await fs.readFile(target, "utf8");
    send(res, 200, { ok: true, file: rel, content });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/open-editor") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; editor launch is blocked."))) return true;
    const input = await bodyJson(req);
    const toolArgs = { file: safeString(input.file, 260) };
    send(res, 200, await executeTool("open_in_editor", toolArgs, ownerToolOptions("open_in_editor", toolArgs)));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/computer/escalate") {
    const input = await bodyJson(req);
    const escArgs = {
      topic: safeString(input.topic, 200) || "ULTRON Capability Gap",
      question: safeString(input.question, 2500),
      context: safeString(input.context, 4000),
      openInEditor: input.openInEditor !== false
    };
    send(res, 200, await executeTool("escalate_capability_gap", escArgs, ownerToolOptions("escalate_capability_gap", escArgs)));
    return true;
  }
  return false;
}
