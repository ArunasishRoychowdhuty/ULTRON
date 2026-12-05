import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { ensureStore, readJson, updateJson, logEvent, APP_ROOT, DATA_ROOT } from "../../../ultron-core/ultron-memory/store.mjs";
import { bootstrapMemoryDbFromJson, getMemoryStats, listMemories, appendAuditEntry, verifyAuditChain } from "../../../ultron-core/ultron-memory/memory-db.mjs";
import { backfillMemoryEmbeddings, searchMemoryHybridVector } from "../../../ultron-core/ultron-memory/vector-memory.mjs";
import { getOwnerProfile, updateOwnerProfile as saveOwnerProfile } from "../../../ultron-core/ultron-memory/memory-gateway.mjs";
import { listAutopilotMissions, saveAutopilotMission, deleteAutopilotMission, runAutopilotMissionNow } from "../../../ultron-core/ultron-system/autopilot-scheduler.mjs";
import { syncWithHermes } from "../../../ultron-core/ultron-memory/hermes-sync.mjs";
import { runAssistantTurn } from "../../../ultron-core/ultron-orchestrator/agents.mjs";
import { planGoalWorkflow, runGoalWorkflow } from "../../../ultron-core/ultron-orchestrator/goal-workflow.mjs";
import { getPublicProviderConfig, getProviderReadiness, saveProviderConfig } from "../../../ultron-core/ultron-model-router/providers.mjs";
import { executeTool } from "../../../ultron-core/ultron-tools/tools.mjs";
import { runNativeWindowsPerceive, runAntigravityCli, checkGitAvailability } from "../../../ultron-core/ultron-tools/native-and-agy.mjs";
import { shutdownNativeAgent, getNativeOsSnapshot } from "../../../ultron-core/ultron-desktop/native-client.mjs";
import { stopDesktopCompanion } from "../../../ultron-core/ultron-desktop/companion.mjs";
import { shutdownVoiceDaemon, publishVoicePipelineEvent } from "../../../ultron-core/ultron-voice/voice-service.mjs";
import { startProcessMonitor, stopProcessMonitor, getProcessMonitorStatus, takeProcessMonitorSnapshot } from "../../../ultron-core/ultron-system/process-monitor.mjs";
import { startProactiveEngine, stopProactiveEngine, getProactiveEngineStatus } from "../../../ultron-core/ultron-system/proactive-engine.mjs";
import { observeSuccessfulWorkflow, getAutoMacroDetectorStatus } from "../../../ultron-core/ultron-skill-macros/auto-macro-detector.mjs";
import { resolveBuiltinFastCommand } from "../../../ultron-core/ultron-orchestrator/fast-command-router.mjs";
import { getMirageStatus } from "../../../ultron-core/ultron-desktop/mirage-client.mjs";
import { discoverLocalServer, localLlmStatus, get8GBRamProfile, getHybridEngineStatus, runTwoTierHybridTurn } from "../../../ultron-engines/ultron-local-llm/index.mjs";
import { getEngineeringStatus } from "../../../ultron-engines/ultron-code-engine/bridge.mjs";
import { listMissions } from "../../../ultron-core/ultron-missions/mission-supervisor.mjs";
import {
  runStartupLifecycle,
  startRuntimeWatchdog,
  stopRuntimeWatchdog,
  captureRuntimeHealthSnapshot,
  getAssistantRuntimeStatus,
  rotateLogsIfNeeded
} from "../../../ultron-core/ultron-runtime/gateway.mjs";
import {
  KILL_SWITCH_PATH,
  PORT,
  HOST,
  isKillSwitchActive,
  requireKillSwitchOff,
  send,
  verifySameOriginAndJson,
  bodyJson,
  safeString,
  serveStatic,
  initLocalApiToken
} from "./http-utils.mjs";
import { buildPendingChangeView, handleChangeRoutes } from "./routes/changes.mjs";
import { handleBridgeRoutes } from "./routes/bridges.mjs";
import { handleComputerRoutes } from "./routes/computer.mjs";
import { handleMissionAndSkillRoutes } from "./routes/missions-and-skills.mjs";

const PKG = JSON.parse(await fs.readFile(path.join(APP_ROOT, "package.json"), "utf8"));
const APP_VERSION = PKG.version || "1.0.0";

const LOCAL_API_TOKEN = initLocalApiToken(DATA_ROOT);

const server = http.createServer(async (req, res) => {
  try {
    const activePort = server.address()?.port || PORT;
    const guard = verifySameOriginAndJson(req, activePort, LOCAL_API_TOKEN);
    if (guard) {
      send(res, guard.status, { error: guard.error });
      return;
    }

    const url = new URL(req.url, `http://127.0.0.1:${activePort}`);
    if (req.method === "GET" && url.pathname === "/api/health") {
      send(res, 200, {
        ok: true,
        name: "ULTRON",
        version: APP_VERSION,
        host: HOST,
        port: activePort,
        uptimeSeconds: Math.round(process.uptime()),
        dataDirectory: DATA_ROOT
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      const [memory, skills, tasks, events, changes, chats, providers, killSwitch] = await Promise.all([
        readJson("memory.json", { items: [] }),
        readJson("skills.json", { items: [] }),
        readJson("tasks.json", { items: [] }),
        readJson("events.json", { items: [] }),
        readJson("changes.json", { items: [] }),
        readJson("chats.json", { items: [] }),
        getPublicProviderConfig(),
        isKillSwitchActive()
      ]);
      const pendingChanges = await Promise.all(
        changes.items.filter(x => x.status === "pending").map(buildPendingChangeView)
      );
      const recentChanges = changes.items
        .filter(x => x.status === "approved" || x.status === "rolled_back")
        .slice(0, 15)
        .map(({ content, ...meta }) => meta);
      const ftsMemory = listMemories({ limit: 150 });
      send(res, 200, {
        memory: ftsMemory.length ? ftsMemory : memory.items.slice(0, 100),
        memoryStats: getMemoryStats(),
        skills: skills.items,
        tasks: tasks.items.slice(0, 30),
        missions: listMissions(25),
        events: events.items.slice(0, 60),
        changes: pendingChanges,
        recentChanges,
        chatHistory: (chats.items || []).slice(-60),
        killSwitch,
        providers,
        processMonitor: getProcessMonitorStatus(),
        proactiveEngine: getProactiveEngineStatus(),
        pc: {
          platform: os.platform(),
          release: os.release(),
          cpu: os.cpus()[0]?.model || "Unknown",
          cores: os.cpus().length,
          totalGB: +(os.totalmem() / 1024 ** 3).toFixed(1),
          freeGB: +(os.freemem() / 1024 ** 3).toFixed(1),
          uptimeHours: +(os.uptime() / 3600).toFixed(1)
        }
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/process-monitor") {
      send(res, 200, getProcessMonitorStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/process-monitor/snapshot") {
      send(res, 200, await takeProcessMonitorSnapshot());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/proactive/status") {
      send(res, 200, getProactiveEngineStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/auto-macros/status") {
      send(res, 200, await getAutoMacroDetectorStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chat/history") {
      const chats = await readJson("chats.json", { items: [] });
      send(res, 200, { items: (chats.items || []).slice(-60) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/profile") {
      send(res, 200, { ok: true, profile: await getOwnerProfile() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/profile") {
      const input = await bodyJson(req);
      const profile = await saveOwnerProfile(input, { replace: input.replace === true, source: "owner" });
      send(res, 200, { ok: true, profile });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/workflows/goal") {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; goal workflows are blocked."))) return;
      const input = await bodyJson(req);
      const goal = safeString(input.goal || input.objective, 6000);
      if (goal.length < 5) return send(res, 400, { error: "Goal must contain at least 5 characters." });
      if (input.planOnly === true || input.dryRun === true) {
        const plan = await planGoalWorkflow(goal, { customSteps: Array.isArray(input.steps) ? input.steps : null });
        send(res, 200, { ok: true, dryRun: true, ...plan });
        return;
      }
      const result = await runGoalWorkflow({
        goal,
        visibleBrowser: input.visibleBrowser !== false,
        persistentProfile: input.persistentProfile !== false,
        escalateOnFailure: input.escalateOnFailure !== false,
        customSteps: Array.isArray(input.steps) ? input.steps : null
      });
      send(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/autopilot/missions") {
      send(res, 200, { ok: true, items: await listAutopilotMissions() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/autopilot/missions") {
      const input = await bodyJson(req);
      const saved = await saveAutopilotMission(input);
      send(res, 201, { ok: true, item: saved });
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/autopilot/missions/")) {
      const id = url.pathname.split("/").pop();
      send(res, 200, await deleteAutopilotMission(id));
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/autopilot/missions/") && url.pathname.endsWith("/run")) {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; autopilot missions are blocked."))) return;
      const parts = url.pathname.split("/");
      const id = parts[4];
      const input = await bodyJson(req);
      const resRun = await runAutopilotMissionNow(id, { dryRun: Boolean(input.dryRun) });
      send(res, 200, resRun);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/memory/semantic") {
      const q = safeString(url.searchParams.get("q") || "", 500);
      const tier = safeString(url.searchParams.get("tier") || "", 30) || null;
      send(res, 200, await searchMemoryHybridVector(q, { tier, limit: Number(url.searchParams.get("limit")) || 12 }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/memory/embed-backfill") {
      const input = await bodyJson(req);
      send(res, 200, await backfillMemoryEmbeddings({ limit: Number(input.limit) || 40 }));
      return;
    }
    if (req.method === "DELETE" && url.pathname === "/api/chat/history") {
      await updateJson("chats.json", { items: [] }, () => ({ items: [] }));
      await logEvent("chat", "Owner cleared server chat history");
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && ["/api/chat", "/api/chat/stream"].includes(url.pathname)) {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active. Disable it in Desktop Control before sending commands."))) return;
      const input = await bodyJson(req), text = safeString(input.text || input.message, 12000);
      if (!text) return send(res, 400, { error: "Message is empty." });
      const storedChats = input.freshSession === true ? { items: [] } : await readJson("chats.json", { items: [] });
      const fallbackHistory = (storedChats.items || []).slice(-12).map(x => ({ role: x.role, content: x.content }));
      const history = input.freshSession === true
        ? (Array.isArray(input.history)
            ? input.history.filter(x => x && typeof x === "object" && ["user", "assistant"].includes(x.role)).slice(-12).map(x => ({ role: x.role, content: safeString(x.content, 10000) }))
            : [])
        : (Array.isArray(input.history) && input.history.length
            ? input.history.filter(x => x && typeof x === "object" && ["user", "assistant"].includes(x.role)).slice(-12).map(x => ({ role: x.role, content: safeString(x.content, 10000) }))
            : fallbackHistory);
      const requestId = safeString(input.requestId || randomUUID(), 120);
      const streaming = url.pathname === "/api/chat/stream";
      const emitSse = (event, payload) => {
        if (!streaming || res.destroyed || res.writableEnded) return;
        res.write("event: " + event + "\n");
        res.write("data: " + JSON.stringify(payload ?? {}) + "\n\n");
      };
      if (streaming) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no"
        });
        res.flushHeaders?.();
        emitSse("status", { stage: "received", requestId });
      }
      const osSnapshot = await getNativeOsSnapshot({ windowLimit: 5, timeoutMs: 3500 }).catch(() => null);
      if (streaming) emitSse("status", { stage: "context_ready", snapshotAvailable: Boolean(osSnapshot) });
      const createFastTokenGate = () => {
        let pending = "";
        let escalated = false;
        const sentinel = "ESCALATE_DEEP";
        return {
          push(chunk) {
            if (escalated || typeof chunk !== "string" || !chunk) return;
            pending += chunk;
            if (pending.trimStart().toUpperCase().startsWith(sentinel)) {
              escalated = true; pending = ""; return;
            }
            let keep = 0;
            for (let n = 1; n <= Math.min(sentinel.length - 1, pending.length); n++) {
              if (sentinel.startsWith(pending.slice(-n).toUpperCase())) keep = n;
            }
            const ready = keep ? pending.slice(0, -keep) : pending;
            pending = keep ? pending.slice(-keep) : "";
            if (ready) emitSse("token", { text: ready });
          },
          flush() {
            if (!escalated && pending) emitSse("token", { text: pending });
            pending = "";
          }
        };
      };
      const nowUser = new Date().toISOString();
      await updateJson("chats.json", { items: [] }, db => {
        db.items.push({ id: randomUUID(), role: "user", content: text, at: nowUser });
        db.items = db.items.slice(-100);
        return db;
      });
      publishVoicePipelineEvent({ requestId, stage: "received", source: input.requestSource, detail: "Control Center received the command." });
      try {
        const hybrid = await runTwoTierHybridTurn({
          prompt: text,
          osSnapshot,
          fastCommandResolver: (promptText, snapshot) => resolveBuiltinFastCommand(promptText, snapshot),
          macroExecutor: async (toolName, toolArgs) => {
            emitSse("tool_start", { tool: toolName, source: "macro" });
            publishVoicePipelineEvent({ requestId, stage: "tool_start", source: input.requestSource, tool: toolName, detail: "Deterministic macro tool started." });
            try {
              const output = await executeTool(toolName, toolArgs);
              publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: output?.ok !== false && !output?.error, detail: "Deterministic macro tool returned." });
              emitSse("tool_end", { tool: toolName, ok: output?.ok !== false && !output?.error });
              return output;
            } catch (error) {
              publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: false, detail: String(error?.message || error) });
              throw error;
            }
          },
          fastInfer: async (promptText) => {
            publishVoicePipelineEvent({ requestId, stage: "thinking", source: input.requestSource, detail: "Fast model is generating a plan." });
            emitSse("status", { stage: "thinking", modelRole: "fast" });
            const observedSteps = [];
            const tokenGate = createFastTokenGate();
            const result = await runAssistantTurn({
              text: promptText, history, providerKind: "chat", osSnapshot,
              onToken: streaming ? tokenGate.push : null,
              toolExecutor: async (toolName, toolArgs) => {
                let output;
                emitSse("tool_start", { tool: toolName, source: "llm" });
                publishVoicePipelineEvent({ requestId, stage: "tool_start", source: input.requestSource, tool: toolName, detail: "Tool call started." });
                try {
                  output = await executeTool(toolName, toolArgs);
                  publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: output?.ok !== false && !output?.error, detail: "Tool call returned." });
                  emitSse("tool_end", { tool: toolName, ok: output?.ok !== false && !output?.error });
                }
                catch (error) {
                  publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: false, detail: String(error?.message || error) });
                  emitSse("tool_end", { tool: toolName, ok: false, error: String(error?.message || error) });
                  output = { error: String(error?.message || error) };
                  observedSteps.push({ tool: toolName, args: toolArgs, output });
                  throw error;
                }
                observedSteps.push({ tool: toolName, args: toolArgs, output });
                return output;
              }
            });
            tokenGate.flush();
            const autoMacro = await observeSuccessfulWorkflow({ prompt: text, steps: observedSteps }).catch(() => null);
            if (autoMacro?.compiled) result.autoMacro = autoMacro;
            return result;
          },
          deepInfer: async (promptText) => {
            publishVoicePipelineEvent({ requestId, stage: "thinking", source: input.requestSource, detail: "Analysis model is reasoning." });
            emitSse("status", { stage: "thinking", modelRole: "analysis" });
            const observedSteps = [];
            const result = await runAssistantTurn({
              text: promptText, history, providerKind: "research", osSnapshot,
              onToken: streaming ? token => emitSse("token", { text: token }) : null,
              toolExecutor: async (toolName, toolArgs) => {
                let output;
                emitSse("tool_start", { tool: toolName, source: "llm" });
                publishVoicePipelineEvent({ requestId, stage: "tool_start", source: input.requestSource, tool: toolName, detail: "Tool call started." });
                try {
                  output = await executeTool(toolName, toolArgs);
                  publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: output?.ok !== false && !output?.error, detail: "Tool call returned." });
                  emitSse("tool_end", { tool: toolName, ok: output?.ok !== false && !output?.error });
                }
                catch (error) {
                  publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: false, detail: String(error?.message || error) });
                  emitSse("tool_end", { tool: toolName, ok: false, error: String(error?.message || error) });
                  output = { error: String(error?.message || error) };
                  observedSteps.push({ tool: toolName, args: toolArgs, output });
                  throw error;
                }
                observedSteps.push({ tool: toolName, args: toolArgs, output });
                return output;
              }
            });
            const autoMacro = await observeSuccessfulWorkflow({ prompt: text, steps: observedSteps }).catch(() => null);
            if (autoMacro?.compiled) result.autoMacro = autoMacro;
            return result;
          }
        });
        let result;
        if (hybrid.tierUsed === "tier0_zero_llm_macro") {
          const steps = Array.isArray(hybrid.result?.stepResults) ? hybrid.result.stepResults : [];
          const summary = steps.map(s => `${s.tool}: ${JSON.stringify(s.output ?? s.result ?? {}).slice(0, 400)}`).join("\n");
          result = {
            answer: summary ? `Executed deterministic macro '${hybrid.macroId}' (0 LLM calls):\n${summary}` : `Executed deterministic macro '${hybrid.macroId}' (0 LLM calls).`,
            provider: "local-macro",
            model: "tier0-zero-llm-jit",
            routing: { role: "tier0_macro", reason: "deterministic_skill_macro", reasoningMode: "none" },
            tierUsed: hybrid.tierUsed,
            macroId: hybrid.macroId,
            durationMs: hybrid.durationMs,
            llmCalls: 0,
            transcript: steps
          };
        } else {
          result = {
            ...(hybrid.result || {}),
            tierUsed: hybrid.tierUsed,
            durationMs: hybrid.durationMs
          };
        }
        publishVoicePipelineEvent({ requestId, stage: "response_ready", source: input.requestSource, provider: result.provider, model: result.model, detail: "AI response ready. " + (result.transcript?.length || 0) + " tool call(s) recorded." });
        result.requestId = requestId;
        const roleTag = result.routing?.role && result.routing.role !== "primary" ? ` [${result.routing.role}]` : "";
        const meta = (result.provider || "model").toUpperCase() + " · " + (result.model || "") + roleTag;
        await updateJson("chats.json", { items: [] }, db => {
          db.items.push({
            id: randomUUID(),
            role: "assistant",
            content: result.answer,
            provider: result.provider,
            model: result.model,
            meta,
            toolCount: result.transcript?.length || 0,
            at: new Date().toISOString()
          });
          db.items = db.items.slice(-100);
          return db;
        });
        if (input.voiceReply === true && input.clientSpeaks !== true) {
          const spokenText = String(result.answer || "")
            .replace(/https?:\/\/\S+/gi, " a web link ")
            .replace(/[`*_#>\[\]|~]+/g, " ")
            .replace(/[-=]{2,}/g, " ")
            .replace(/[—–]+/g, ", ")
            .replace(/[\u2600-\u27BF\u{1F300}-\u{1FAFF}•·]+/gu, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180);
          if (spokenText) {
            try {
              const ttsOut = await executeTool("windows_system_action", { action: "voice_speak", params: { text: spokenText } });
              result.voiceSpoken = Boolean(ttsOut?.ok);
              result.voiceBackend = ttsOut?.backend || "";
              if (!result.voiceSpoken && ttsOut?.error) result.voiceError = ttsOut.error;
            } catch (ttsErr) {
              result.voiceSpoken = false;
              result.voiceError = ttsErr.message;
            }
          }
        }
        publishVoicePipelineEvent({ requestId, stage: "complete", source: input.requestSource, provider: result.provider, model: result.model, detail: "Chat request completed." });
        if (streaming) {
          emitSse("done", { result });
          res.end();
        } else {
          send(res, 200, result);
        }
      } catch (err) {
        publishVoicePipelineEvent({ requestId, stage: "error", source: input.requestSource, ok: false, detail: String(err?.message || err) });
        await updateJson("chats.json", { items: [] }, db => {
          db.items.push({
            id: randomUUID(),
            role: "assistant",
            content: "I couldn't complete that request: " + err.message,
            meta: "ERROR",
            at: new Date().toISOString()
          });
          db.items = db.items.slice(-100);
          return db;
        });
        if (streaming) {
          emitSse("error", { message: String(err?.message || err) });
          res.end();
          return;
        }
        throw err;
      }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/providers") {
      const input = await bodyJson(req);
      const config = await saveProviderConfig(input);
      await logEvent("settings", "Model routing configuration updated", { mode: config.mode });
      send(res, 200, config);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/providers/probe") {
      const [discovered, status, readiness] = await Promise.all([
        discoverLocalServer().catch(e => ({ ok: false, error: e.message })),
        localLlmStatus().catch(e => ({ ok: false, error: e.message })),
        getProviderReadiness({ probeLocal: true }).catch(e => ({ error: e.message }))
      ]);
      send(res, 200, { ok: true, discovered, status, readiness, ramProfile: get8GBRamProfile(), hybridEngine: getHybridEngineStatus() });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/safety/kill-switch") {
      send(res, 200, { active: await isKillSwitchActive(), path: KILL_SWITCH_PATH });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/safety/kill-switch") {
      const input = await bodyJson(req);
      const active = Boolean(input.active);
      if (active) {
        await fs.writeFile(KILL_SWITCH_PATH, new Date().toISOString() + "\n", "utf8");
        await shutdownVoiceDaemon().catch(() => {});
      } else {
        await fs.rm(KILL_SWITCH_PATH, { force: true });
      }
      appendAuditEntry({ trustTier: "L5", action: active ? "kill_switch_activated" : "kill_switch_released", actor: "owner" });
      await logEvent("safety", active ? "Emergency kill-switch activated" : "Emergency kill-switch cleared");
      send(res, 200, { active });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/audit/verify") {
      send(res, 200, verifyAuditChain());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/runtime/health") {
      const [snapshot, assistant] = await Promise.all([
        captureRuntimeHealthSnapshot({ probeNative: false, probeProviders: true }),
        getAssistantRuntimeStatus({ checkProcess: false })
      ]);
      send(res, 200, { ok: true, health: snapshot, assistantRuntime: assistant });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/runtime/rotate-logs") {
      send(res, 200, { ok: true, rotated: await rotateLogsIfNeeded() });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/engine/status") {
      const [nativeMetrics, agyDoctor, codeEngine, gitStatus, providers, killSwitch, localLlm, mujoco, assistantRuntime, runtimeHealth] = await Promise.all([
        runNativeWindowsPerceive("metrics").catch(e => ({ ok: false, error: e.message })),
        runAntigravityCli(["doctor"]).catch(e => ({ ok: false, error: e.message })),
        getEngineeringStatus().catch(e => ({ installed: false, error: e.message })),
        checkGitAvailability(),
        getPublicProviderConfig(),
        isKillSwitchActive(),
        executeTool("local_llm_status").catch(e => ({ ok: false, error: e.message })),
        executeTool("mujoco_render", { mode: "status" }).catch(e => ({ ok: false, error: e.message })),
        getAssistantRuntimeStatus({ checkProcess: false }).catch(e => ({ installed: false, error: e.message })),
        captureRuntimeHealthSnapshot({ probeNative: false, probeProviders: true }).catch(e => ({ status: "unknown", error: e.message }))
      ]);
      const mirageVision = getMirageStatus();
      send(res, 200, {
        ok: true,
        mirageVision,
        nativeWindowsEngine: nativeMetrics,
        antigravitySdk: agyDoctor,
        codeEngine,
        git: gitStatus,
        memoryStats: getMemoryStats(),
        auditChain: verifyAuditChain(),
        providers,
        killSwitch,
        localLlm,
        mujoco,
        assistantRuntime,
        runtimeHealth
      });
      return;
    }

    if (await handleBridgeRoutes(req, res, url)) return;
    if (await handleComputerRoutes(req, res, url)) return;
    if (await handleChangeRoutes(req, res, url)) return;
    if (await handleMissionAndSkillRoutes(req, res, url)) return;

    if (url.pathname.startsWith("/api/")) {
      send(res, 404, { error: "API endpoint not found." });
      return;
    }
    if (req.method === "GET") {
      await serveStatic(req, res, url);
      return;
    }
    send(res, 405, { error: "Method not allowed." });
  } catch (err) {
    console.error("ULTRON request error:", err.stack || err);
    send(res, err.statusCode || 500, { error: err.message || "Internal server error." });
  }
});

await ensureStore();
void startProcessMonitor({ intervalMs: 15_000 }).catch(err => console.error("ULTRON process monitor startup skipped:", err.message));
void startProactiveEngine({
  intervalMs: 60_000,
  dailyBriefingAt: process.env.ULTRON_DAILY_BRIEFING_AT || "09:00",
  readPowerStatus: () => executeTool("windows_power_status", {}),
  readTopProcesses: () => executeTool("windows_processes", { action: "list", sortBy: "memory", limit: 5 }),
  speak: text => executeTool("windows_system_action", { action: "voice_speak", params: { text: String(text || "").slice(0, 360) } })
}).catch(err => console.error("ULTRON proactive engine startup skipped:", err.message));
await bootstrapMemoryDbFromJson().catch(err => console.error("ULTRON SQLite memory bootstrap skipped:", err.message));
void syncWithHermes().catch(err => console.error("ULTRON Hermes startup sync skipped:", err.message));
void runStartupLifecycle({ probeNative: false }).catch(err => console.error("ULTRON startup lifecycle check skipped:", err.message));
startRuntimeWatchdog(60_000);
process.once("SIGINT", async () => {
  stopRuntimeWatchdog();
  stopProcessMonitor();
  stopProactiveEngine();
  stopDesktopCompanion();
  await shutdownVoiceDaemon().catch(() => {});
  await shutdownNativeAgent().catch(() => {});
  process.exit(0);
});
process.once("SIGTERM", async () => {
  stopRuntimeWatchdog();
  stopProcessMonitor();
  stopProactiveEngine();
  stopDesktopCompanion();
  await shutdownVoiceDaemon().catch(() => {});
  await shutdownNativeAgent().catch(() => {});
  process.exit(0);
});
server.requestTimeout = Math.max(300000, Number(process.env.ULTRON_HTTP_REQUEST_TIMEOUT_MS) || 1200000);
server.listen(PORT, HOST, () => {
  const actualPort = server.address()?.port || PORT;
  console.log("ULTRON running at http://" + HOST + ":" + actualPort);
  console.log("Runtime data: " + DATA_ROOT);
});
server.on("error", err => {
  console.error(err);
  process.exitCode = 1;
});
