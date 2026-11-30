import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { ensureStore, readJson, updateJson, logEvent, APP_ROOT, DATA_ROOT } from "../../../core/memory/store.mjs";
import { bootstrapMemoryDbFromJson, getMemoryStats, listMemories, appendAuditEntry, verifyAuditChain } from "../../../core/memory/memory-db.mjs";
import { syncWithHermes } from "../../../core/memory/hermes-sync.mjs";
import { runAssistantTurn } from "../../../core/orchestrator/agents.mjs";
import { getPublicProviderConfig, saveProviderConfig } from "../../../core/model-router/providers.mjs";
import { executeTool } from "../../../core/tools/tools.mjs";
import { runNativeWindowsPerceive, runAntigravityCli, checkGitAvailability } from "../../../core/tools/native-and-agy.mjs";
import { shutdownNativeAgent } from "../../../core/desktop/native-client.mjs";
import { discoverLocalServer, localLlmStatus, get8GBRamProfile } from "../../../engines/local-llm/index.mjs";
import { getEngineeringStatus } from "../../../engines/code-engine/bridge.mjs";
import { listMissions } from "../../../core/missions/mission-supervisor.mjs";
import {
  runStartupLifecycle,
  startRuntimeWatchdog,
  stopRuntimeWatchdog,
  captureRuntimeHealthSnapshot,
  getAssistantRuntimeStatus,
  rotateLogsIfNeeded
} from "../../../core/runtime/gateway.mjs";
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
  serveStatic
} from "./http-utils.mjs";
import { buildPendingChangeView, handleChangeRoutes } from "./routes/changes.mjs";
import { handleBridgeRoutes } from "./routes/bridges.mjs";
import { handleComputerRoutes } from "./routes/computer.mjs";
import { handleMissionAndSkillRoutes } from "./routes/missions-and-skills.mjs";

const PKG = JSON.parse(await fs.readFile(path.join(APP_ROOT, "package.json"), "utf8"));
const APP_VERSION = PKG.version || "1.0.0";

const server = http.createServer(async (req, res) => {
  try {
    const activePort = server.address()?.port || PORT;
    const guard = verifySameOriginAndJson(req, activePort);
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
    if (req.method === "GET" && url.pathname === "/api/chat/history") {
      const chats = await readJson("chats.json", { items: [] });
      send(res, 200, { items: (chats.items || []).slice(-60) });
      return;
    }
    if (req.method === "DELETE" && url.pathname === "/api/chat/history") {
      await updateJson("chats.json", { items: [] }, () => ({ items: [] }));
      await logEvent("chat", "Owner cleared server chat history");
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active. Disable it in Desktop Control before sending commands."))) return;
      const input = await bodyJson(req), text = safeString(input.text, 12000);
      if (!text) return send(res, 400, { error: "Message is empty." });
      const storedChats = await readJson("chats.json", { items: [] });
      const fallbackHistory = (storedChats.items || []).slice(-12).map(x => ({ role: x.role, content: x.content }));
      const history = Array.isArray(input.history) && input.history.length
        ? input.history.filter(x => ["user", "assistant"].includes(x.role)).slice(-12).map(x => ({ role: x.role, content: safeString(x.content, 10000) }))
        : fallbackHistory;
      const nowUser = new Date().toISOString();
      await updateJson("chats.json", { items: [] }, db => {
        db.items.push({ id: randomUUID(), role: "user", content: text, at: nowUser });
        db.items = db.items.slice(-100);
        return db;
      });
      try {
        const result = await runAssistantTurn({ text, history });
        const meta = (result.provider || "model").toUpperCase() + " · " + (result.model || "");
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
        send(res, 200, result);
      } catch (err) {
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
      const [discovered, status] = await Promise.all([
        discoverLocalServer().catch(e => ({ ok: false, error: e.message })),
        localLlmStatus().catch(e => ({ ok: false, error: e.message }))
      ]);
      send(res, 200, { ok: true, discovered, status, ramProfile: get8GBRamProfile() });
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
        captureRuntimeHealthSnapshot({ probeNative: false }),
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
        captureRuntimeHealthSnapshot({ probeNative: false }).catch(e => ({ status: "unknown", error: e.message }))
      ]);
      send(res, 200, {
        ok: true,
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

    if (req.method === "GET" && url.pathname.startsWith("/api/")) {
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
await bootstrapMemoryDbFromJson().catch(err => console.error("ULTRON SQLite memory bootstrap skipped:", err.message));
await syncWithHermes().catch(err => console.error("ULTRON Hermes startup sync skipped:", err.message));
await runStartupLifecycle({ probeNative: false }).catch(err => console.error("ULTRON startup lifecycle check skipped:", err.message));
startRuntimeWatchdog(60_000);
process.once("SIGINT", async () => {
  stopRuntimeWatchdog();
  await shutdownNativeAgent().catch(() => {});
  process.exit(0);
});
process.once("SIGTERM", async () => {
  stopRuntimeWatchdog();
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
