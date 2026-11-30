import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { ensureStore, readJson, writeJson, updateJson, logEvent, APP_ROOT, DATA_ROOT, CHANGE_BACKUPS_ROOT } from "../../../core/memory/store.mjs";
import { bootstrapMemoryDbFromJson, addMemoryRecord, deleteMemoryRecord, searchMemoryFTS, getMemoryStats, listMemories, appendAuditEntry, verifyAuditChain } from "../../../core/memory/memory-db.mjs";
import { syncWithHermes, syncHermesMemory, syncHermesSkills } from "../../../core/memory/hermes-sync.mjs";
import { runAssistantTurn, runMultiAgentTask } from "../../../core/orchestrator/agents.mjs";
import { routeTask, normalizeTaskType } from "../../../core/orchestrator/task-router.mjs";
import { getPublicProviderConfig, saveProviderConfig } from "../../../core/model-router/providers.mjs";
import { executeTool, assertSafeProjectPath } from "../../../core/tools/tools.mjs";
import { buildUnifiedDiff } from "../../../core/tools/diff.mjs";
import { runNativeWindowsPerceive, runAntigravityCli, checkGitAvailability } from "../../../core/tools/native-and-agy.mjs";
import { runNativeAgentCommand, shutdownNativeAgent } from "../../../core/desktop/native-client.mjs";
import { isBrowserOpen } from "../../../core/tools/browser-automation.mjs";
import { discoverLocalServer, localLlmStatus, get8GBRamProfile } from "../../../engines/local-llm/index.mjs";
import { getEngineeringStatus } from "../../../engines/code-engine/bridge.mjs";
import { listAppAdapters, runAppAdapterWorkflow } from "../../../core/apps/adapters.mjs";
import { inspectWindowsSystem, executeWindowsSystemAction } from "../../../core/system/windows-manager.mjs";
import {
  createMission,
  getMission,
  listMissions,
  reconcileMissionNode,
  cancelMission,
  runMissionDag
} from "../../../core/missions/mission-supervisor.mjs";
import {
  runStartupLifecycle,
  startRuntimeWatchdog,
  stopRuntimeWatchdog,
  captureRuntimeHealthSnapshot,
  getAssistantRuntimeStatus,
  rotateLogsIfNeeded
} from "../../../core/runtime/gateway.mjs";

const KILL_SWITCH_PATH = path.join(DATA_ROOT, "KILL_SWITCH");
async function isKillSwitchActive() {
  return fs.access(KILL_SWITCH_PATH).then(() => true).catch(() => false);
}

const PUBLIC = path.join(APP_ROOT, "apps", "control-center", "web");
const PORT = Number(process.env.ULTRON_PORT || 8765);
const HOST = "127.0.0.1";
const MAX_BODY = 1_500_000;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const PKG = JSON.parse(await fs.readFile(path.join(APP_ROOT, "package.json"), "utf8"));
const APP_VERSION = PKG.version || "1.0.0";

function send(res, status, data, headers = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  res.writeHead(status, {
    "content-type": typeof data === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  });
  res.end(body);
}

function isAllowedHost(hostHeader, activePort) {
  if (!hostHeader) return true;
  const h = String(hostHeader).trim().toLowerCase();
  return h === `127.0.0.1:${activePort}` || h === `localhost:${activePort}` || h === "127.0.0.1" || h === "localhost";
}

function isAllowedOrigin(originHeader, activePort) {
  if (!originHeader) return true;
  const o = String(originHeader).trim().toLowerCase();
  return o === `http://127.0.0.1:${activePort}` || o === `http://localhost:${activePort}`;
}

function verifySameOriginAndJson(req, activePort) {
  if (!isAllowedHost(req.headers.host, activePort)) {
    return { status: 403, error: "Forbidden host header." };
  }
  const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
  if (!mutating) return null;

  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (secFetchSite && !["same-origin", "same-site", "none"].includes(secFetchSite)) {
    return { status: 403, error: "Cross-site requests are blocked." };
  }
  if (req.headers.origin && !isAllowedOrigin(req.headers.origin, activePort)) {
    return { status: 403, error: "Cross-origin requests are blocked." };
  }
  if (["POST", "PUT", "PATCH"].includes(req.method)) {
    const ct = String(req.headers["content-type"] || "").trim().toLowerCase();
    if (!/^application\/json(\s*;|$)/.test(ct)) {
      return { status: 415, error: "Content-Type must be application/json." };
    }
  }
  return null;
}

async function bodyJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new Error("Request body too large.");
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON request body.");
    err.statusCode = 400;
    throw err;
  }
}

function safeString(x, max = 5000) {
  return String(x ?? "").trim().slice(0, max);
}

async function buildPendingChangeView(item) {
  const { content, ...meta } = item;
  let original = null;
  try {
    const { target } = await assertSafeProjectPath(item.workspace, item.file);
    original = await fs.readFile(target, "utf8").catch(() => null);
  } catch {
    original = null;
  }
  const diffInfo = buildUnifiedDiff(original, content, item.file);
  return {
    ...meta,
    diff: diffInfo.unified,
    added: diffInfo.added,
    removed: diffInfo.removed,
    isNewFile: diffInfo.isNewFile,
    contentLength: content.length,
    content,
    preview: diffInfo.unified
  };
}

async function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";
  const target = path.resolve(PUBLIC, "." + pathname);
  const rel = path.relative(PUBLIC, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    send(res, 403, "Forbidden");
    return;
  }
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) {
      send(res, 404, "Not found");
      return;
    }
    const data = await fs.readFile(target);
    res.writeHead(200, {
      "content-type": MIME[path.extname(target)] || "application/octet-stream",
      "cache-control": pathname.endsWith(".html") ? "no-cache" : "public, max-age=300",
      "x-content-type-options": "nosniff"
    });
    res.end(data);
  } catch {
    send(res, 404, "Not found");
  }
}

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
      if (await isKillSwitchActive()) {
        return send(res, 423, { error: "ULTRON emergency kill-switch is active. Disable it in Desktop Control before sending commands." });
      }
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
    if (req.method === "GET" && url.pathname === "/api/missions") {
      send(res, 200, { ok: true, items: listMissions(40) });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/missions") {
      if (await isKillSwitchActive()) {
        return send(res, 423, { error: "ULTRON emergency kill-switch is active." });
      }
      const input = await bodyJson(req);
      const objective = safeString(input.objective, 10000);
      const workspace = safeString(input.workspace, 120) || "sample-project";
      const rawType = safeString(input.type || input.taskType, 40) || "general";
      if (objective.length < 10) return send(res, 400, { error: "Mission objective must contain at least 10 characters." });
      try { await assertSafeProjectPath(workspace, ""); }
      catch (err) { return send(res, 400, { error: "Invalid project workspace: " + err.message }); }
      const id = randomUUID();
      if (Array.isArray(input.nodes) && input.nodes.length) {
        const mission = createMission({
          missionId: id,
          objective,
          taskType: rawType,
          workspace,
          mode: safeString(input.mode, 30) || "supervised",
          riskTier: safeString(input.riskTier, 10) || "L1",
          nodes: input.nodes
        });
        send(res, 201, { ok: true, mission });
        return;
      }
      runMultiAgentTask(objective, rawType, id, workspace).catch(err => console.error("ULTRON mission failed:", err.message));
      send(res, 202, { id, status: "running", workspace });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/missions/")) {
      const id = url.pathname.split("/")[3];
      const mission = getMission(id);
      if (!mission) return send(res, 404, { error: "Mission not found." });
      send(res, 200, { ok: true, mission });
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/missions/")) {
      const parts = url.pathname.split("/"), id = parts[3], action = parts[4];
      const mission = getMission(id);
      if (!mission) return send(res, 404, { error: "Mission not found." });
      const input = await bodyJson(req);
      if (action === "reconcile") {
        const updated = await reconcileMissionNode(id, {
          decision: safeString(input.decision, 40) || "confirm_completed",
          nodeId: safeString(input.nodeId, 80),
          note: safeString(input.note, 500)
        });
        send(res, 200, { ok: true, mission: updated });
        return;
      }
      if (action === "cancel") {
        const updated = await cancelMission(id, safeString(input.reason, 300) || "Cancelled by owner.");
        send(res, 200, { ok: true, mission: updated });
        return;
      }
      if (action === "resume") {
        if (await isKillSwitchActive()) {
          return send(res, 423, { error: "ULTRON emergency kill-switch is active." });
        }
        if (mission.status === "reconciliation_required") {
          return send(res, 409, { error: "Mission requires owner reconciliation of an interrupted non-idempotent node before resume." });
        }
        const safeExec = {};
        for (const node of mission.dagNodes || []) {
          if (node.status === "completed") continue;
          safeExec[node.nodeId] = async () => ({
            output: `Resumed node '${node.title}' checkpointed at ${new Date().toISOString()}`,
            resumed: true
          });
        }
        const result = await runMissionDag(id, safeExec, { enforceMemoryBudget: false });
        send(res, 200, { ok: result.status === "completed", ...result });
        return;
      }
      send(res, 404, { error: "Unknown mission action." });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/tasks") {
      const input = await bodyJson(req);
      const objective = safeString(input.objective, 10000);
      const workspace = safeString(input.workspace, 120) || "sample-project";
      const rawType = safeString(input.type, 40) || "general";
      if (objective.length < 10) return send(res, 400, { error: "Task objective must contain at least 10 characters." });
      try { await assertSafeProjectPath(workspace, ""); }
      catch (err) { return send(res, 400, { error: "Invalid project workspace: " + err.message }); }
      const id = randomUUID();
      let route;
      try {
        route = routeTask({
          taskId: id,
          taskType: normalizeTaskType(rawType),
          objective,
          workspace,
          mode: rawType === "read_only_inspection" ? "read_only" : "supervised"
        });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
      runMultiAgentTask(objective, rawType, id, workspace).catch(err => console.error("ULTRON task failed:", err.message));
      send(res, 202, { id, status: "running", workspace, route });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/sync/hermes") {
      const result = await syncWithHermes();
      send(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/memory/search") {
      const q = safeString(url.searchParams.get("q") || "", 500);
      const tier = safeString(url.searchParams.get("tier") || "", 30) || null;
      const resSearch = searchMemoryFTS(q, { tier, limit: 50 });
      send(res, 200, resSearch);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/memory") {
      const input = await bodyJson(req);
      const text = safeString(input.text, 3000);
      const allowedCats = ["personal", "project", "preference", "procedure", "episodic", "semantic", "procedural", "failure"];
      const category = allowedCats.includes(input.category) ? input.category : "project";
      if (!text) return send(res, 400, { error: "Memory text is empty." });
      const item = await addMemoryRecord({
        text,
        category,
        rootCause: safeString(input.rootCause || "", 1500),
        verifiedFix: safeString(input.verifiedFix || "", 1500),
        source: "owner"
      });
      await logEvent("memory", "Owner added a memory", { tier: item.tier, category });
      await syncHermesMemory().catch(() => {});
      send(res, 201, item);
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/memory/")) {
      const id = url.pathname.split("/").pop();
      await deleteMemoryRecord(id);
      await logEvent("memory", "A memory was removed", { id });
      await syncHermesMemory().catch(() => {});
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/skills") {
      const input = await bodyJson(req);
      const name = safeString(input.name, 80);
      const description = safeString(input.description, 500);
      const instructions = safeString(input.instructions, 6000);
      if (!name || !description || !instructions) return send(res, 400, { error: "Name, description and instructions are required." });
      const item = { id: randomUUID(), name, description, instructions, category: safeString(input.category, 30) || "custom", enabled: true, createdAt: new Date().toISOString() };
      await updateJson("skills.json", { items: [] }, db => {
        db.items.unshift(item);
        return db;
      });
      await logEvent("skill", "A new skill was added", { name });
      await syncHermesSkills().catch(() => {});
      send(res, 201, item);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/skills/verify") {
      const input = await bodyJson(req);
      const id = safeString(input.id, 120);
      const name = safeString(input.name, 80);
      const description = safeString(input.description, 500);
      const instructions = safeString(input.instructions, 6000);
      const category = safeString(input.category, 30) || "custom";
      const cliArgs = ["skill-verify"];
      if (id) cliArgs.push("--id", id);
      if (name) cliArgs.push("--name", name);
      if (description) cliArgs.push("--description", description);
      if (instructions) cliArgs.push("--instructions", instructions);
      if (category) cliArgs.push("--category", category);
      const result = await runAntigravityCli(cliArgs);
      await logEvent("skill", "Skill Factory isolated verification ran", { skillId: result.skillId || id, passed: Boolean(result.passed) });
      send(res, result.ok ? 200 : 422, result);
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/versions")) {
      const id = url.pathname.split("/")[3];
      const result = await runAntigravityCli(["skill-versions", "--id", id]);
      send(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/rollback")) {
      const id = url.pathname.split("/")[3];
      const input = await bodyJson(req);
      const cliArgs = ["skill-rollback", "--id", id];
      if (Number.isInteger(input.version)) cliArgs.push("--version", String(input.version));
      const result = await runAntigravityCli(cliArgs);
      if (!result.ok) return send(res, 404, { error: "No backup version found for skill rollback." });
      await logEvent("skill", "Skill rolled back to prior version", { id, version: result.skill?.version });
      await syncHermesSkills().catch(() => {});
      send(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/skills/")) {
      const id = url.pathname.split("/").pop();
      const input = await bodyJson(req);
      let updatedItem = null;
      let activationError = "";
      const requestedEnabled = Boolean(input.enabled);
      await updateJson("skills.json", { items: [] }, db => {
        const item = db.items.find(x => x.id === id);
        if (item) {
          if (requestedEnabled && item.pendingActivation) {
            if (item.sandboxVerified !== true || typeof item.benchmarkScore !== "number" || !Number.isFinite(item.benchmarkScore)) {
              activationError = "Skill candidate has no valid sandbox and benchmark evidence.";
              return db;
            }
            item.pendingActivation = false;
            item.ownerActivatedAt = new Date().toISOString();
          }
          item.enabled = requestedEnabled;
          updatedItem = item;
        }
        return db;
      });
      if (activationError) return send(res, 409, { error: activationError });
      if (!updatedItem) return send(res, 404, { error: "Skill not found." });
      appendAuditEntry({
        trustTier: "L2",
        action: updatedItem.enabled ? "skill_owner_activated" : "skill_disabled",
        actor: "owner",
        detail: { id: updatedItem.id, name: updatedItem.name, version: updatedItem.version || 1 }
      });
      await logEvent("skill", "Skill status changed", { name: updatedItem.name, enabled: updatedItem.enabled, ownerActivated: Boolean(updatedItem.ownerActivatedAt) });
      await syncHermesSkills().catch(() => {});
      send(res, 200, updatedItem);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/providers") {
      const input = await bodyJson(req);
      const config = await saveProviderConfig(input);
      await logEvent("settings", "Model routing configuration updated", { mode: config.mode });
      send(res, 200, config);
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/changes/")) {
      const parts = url.pathname.split("/"), id = parts[3], action = parts[4];
      const db = await readJson("changes.json", { items: [] }), item = db.items.find(x => x.id === id);
      if (!item) return send(res, 404, { error: "Change proposal not found." });
      if (action === "rollback") {
        if (item.status !== "approved") return send(res, 409, { error: "Only approved changes can be rolled back." });
        const { target } = await assertSafeProjectPath(item.workspace, item.file);
        const currentOnDisk = await fs.readFile(target, "utf8").catch(() => null);
        const currentHash = currentOnDisk === null ? null : createHash("sha256").update(currentOnDisk).digest("hex");
        if (item.appliedHash && currentHash !== item.appliedHash) {
          return send(res, 409, { error: "File was modified after approval; refusing unsafe rollback." });
        }
        if (item.originalHash === null) {
          await fs.rm(target, { force: true });
        } else {
          if (!item.backupFile) return send(res, 409, { error: "No backup snapshot recorded for this change." });
          const backupPath = path.join(CHANGE_BACKUPS_ROOT, path.basename(item.backupFile));
          const priorContent = await fs.readFile(backupPath, "utf8");
          const temp = `${target}.${randomUUID()}.ultron-tmp`;
          try {
            await fs.writeFile(temp, priorContent, "utf8");
            await fs.rename(temp, target);
          } catch (err) {
            await fs.rm(temp, { force: true }).catch(() => {});
            throw err;
          }
        }
        await updateJson("changes.json", { items: [] }, latest => {
          const targetItem = latest.items.find(x => x.id === id);
          if (targetItem) {
            targetItem.status = "rolled_back";
            targetItem.rolledBackAt = new Date().toISOString();
          }
          return latest;
        });
        appendAuditEntry({ trustTier: "L3", action: "change_rolled_back", actor: "owner", detail: { id, workspace: item.workspace, file: item.file } });
        await logEvent("approval", "Owner rolled back an applied change", { workspace: item.workspace, file: item.file, id });
        send(res, 200, { ok: true, status: "rolled_back" });
        return;
      }
      if (item.status !== "pending") return send(res, 404, { error: "Pending change not found." });
      if (action === "reject") {
        await updateJson("changes.json", { items: [] }, latest => {
          const targetItem = latest.items.find(x => x.id === id && x.status === "pending");
          if (targetItem) {
            targetItem.status = "rejected";
            targetItem.reviewedAt = new Date().toISOString();
          }
          return latest;
        });
        appendAuditEntry({ trustTier: "L1", action: "change_rejected", actor: "owner", detail: { id, workspace: item.workspace, file: item.file } });
        await logEvent("approval", "Owner rejected a file change", { id });
        send(res, 200, { ok: true });
        return;
      }
      if (action === "approve") {
        const { target } = await assertSafeProjectPath(item.workspace, item.file);
        const current = await fs.readFile(target, "utf8").catch(() => null);
        const hash = current === null ? null : createHash("sha256").update(current).digest("hex");
        if (hash !== item.originalHash) return send(res, 409, { error: "File changed since proposal. Reopen and review before approving." });
        let backupFile = null;
        if (current !== null) {
          await fs.mkdir(CHANGE_BACKUPS_ROOT, { recursive: true });
          backupFile = `${id}.bak`;
          await fs.writeFile(path.join(CHANGE_BACKUPS_ROOT, backupFile), current, "utf8");
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        const temp = `${target}.${randomUUID()}.ultron-tmp`;
        try {
          await fs.writeFile(temp, item.content, "utf8");
          await fs.rename(temp, target);
        } catch (err) {
          await fs.rm(temp, { force: true }).catch(() => {});
          throw err;
        }
        const appliedHash = createHash("sha256").update(item.content).digest("hex");
        await updateJson("changes.json", { items: [] }, latest => {
          const targetItem = latest.items.find(x => x.id === id && x.status === "pending");
          if (targetItem) {
            targetItem.status = "approved";
            targetItem.reviewedAt = new Date().toISOString();
            targetItem.backupFile = backupFile;
            targetItem.appliedHash = appliedHash;
          }
          return latest;
        });
        appendAuditEntry({ trustTier: "L3", action: "change_approved", actor: "owner", detail: { id, workspace: item.workspace, file: item.file, appliedHash } });
        await logEvent("approval", "Owner approved a staged file change", { workspace: item.workspace, file: item.file });
        send(res, 200, { ok: true, appliedHash, rollbackAvailable: true });
        return;
      }
      send(res, 404, { error: "Unknown change action." });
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
    if (req.method === "GET" && url.pathname === "/api/providers/probe") {
      const [discovered, status] = await Promise.all([
        discoverLocalServer().catch(e => ({ ok: false, error: e.message })),
        localLlmStatus().catch(e => ({ ok: false, error: e.message }))
      ]);
      send(res, 200, {
        ok: true,
        discovered,
        status,
        ramProfile: get8GBRamProfile()
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/system/inventory") {
      const category = safeString(url.searchParams.get("category") || "summary", 32) || "summary";
      const data = await inspectWindowsSystem(category);
      send(res, 200, data);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/system/action") {
      if (await isKillSwitchActive()) {
        return send(res, 423, { error: "ULTRON emergency kill-switch is active; system actions are blocked." });
      }
      const input = await bodyJson(req);
      const result = await executeWindowsSystemAction({
        action: safeString(input.action, 60),
        params: input.params && typeof input.params === "object" ? input.params : {}
      });
      send(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/apps/adapters") {
      send(res, 200, { ok: true, adapters: listAppAdapters() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/apps/workflow") {
      if (await isKillSwitchActive()) {
        return send(res, 423, { error: "ULTRON emergency kill-switch is active; app workflows are blocked." });
      }
      const input = await bodyJson(req);
      const result = await runAppAdapterWorkflow({
        app: safeString(input.app, 32),
        action: safeString(input.action, 60),
        params: input.params && typeof input.params === "object" ? input.params : {}
      });
      send(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/computer/uia") {
      const input = await bodyJson(req);
      const mode = safeString(input.mode || "tree", 32);
      if (mode === "tree") {
        const result = await executeTool("windows_uia_tree", {
          hwnd: Number(input.hwnd) || 0,
          maxDepth: Number(input.maxDepth) || 3,
          maxNodes: Number(input.maxNodes) || 60
        });
        send(res, 200, result);
        return;
      }
      if (mode === "read_text") {
        const result = await executeTool("windows_uia_read_text", {
          hwnd: Number(input.hwnd) || 0,
          target: safeString(input.target, 200),
          maxChars: Number(input.maxChars) || 4000
        });
        send(res, 200, result);
        return;
      }
      if (mode === "action") {
        if (await isKillSwitchActive()) {
          return send(res, 423, { error: "ULTRON emergency kill-switch is active; UIA actions are blocked." });
        }
        const result = await executeTool("windows_uia_action", {
          targetHwnd: Number(input.hwnd || input.targetHwnd) || 0,
          target: safeString(input.target, 200),
          action: safeString(input.action || "auto", 32),
          value: safeString(input.value, 2000),
          purpose: safeString(input.purpose, 200) || "Owner Control Center UIA action",
          dryRun: Boolean(input.dryRun)
        });
        send(res, 200, result);
        return;
      }
      return send(res, 400, { error: "Unsupported UIA mode. Use tree, read_text, or action." });
    }
    if (req.method === "POST" && url.pathname === "/api/computer/capture") {
      const input = await bodyJson(req);
      const result = await executeTool("windows_screen_capture", input.hwnd ? { hwnd: Number(input.hwnd) } : {});
      send(res, 200, result);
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
      const rotated = await rotateLogsIfNeeded();
      send(res, 200, { ok: true, rotated });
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
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/computer/window") {
      if (await isKillSwitchActive()) {
        send(res, 423, { error: "ULTRON emergency kill-switch is active; window actions are blocked." });
        return;
      }
      const input = await bodyJson(req);
      const action = safeString(input.action, 32);
      const hwnd = input.hwnd !== undefined ? Number(input.hwnd) : 0;
      const title = safeString(input.title, 160);
      if (action === "focus") {
        const result = await executeTool("windows_focus", { ...(hwnd ? { hwnd } : {}), ...(title ? { title } : {}) });
        appendAuditEntry({ trustTier: "L2", action: "control_center_window_focus", actor: "owner", detail: { hwnd, title } });
        send(res, 200, result);
        return;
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
        return;
      }
      if (action === "close_safe") {
        if ((!Number.isSafeInteger(hwnd) || hwnd <= 0) && !title) {
          send(res, 400, { error: "A valid hwnd or title is required for close_safe." });
          return;
        }
        const result = await runNativeAgentCommand("window_close_safe", { hwnd, title, force: false, dryRun: Boolean(input.dryRun) }, { timeoutMs: 6000 });
        appendAuditEntry({ trustTier: "L2", action: "control_center_window_close_safe", actor: "owner", detail: { hwnd, title, dryRun: Boolean(input.dryRun) } });
        send(res, 200, result);
        return;
      }
      send(res, 400, { error: "Unsupported window action." });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/computer/browser") {
      if (await isKillSwitchActive()) {
        send(res, 423, { error: "ULTRON emergency kill-switch is active; browser actions are blocked." });
        return;
      }
      const input = await bodyJson(req);
      const action = safeString(input.action, 32);
      const allowed = new Set(["open", "navigate", "snapshot", "click", "type", "screenshot", "eval", "close"]);
      if (!allowed.has(action)) {
        send(res, 400, { error: "Unsupported browser action." });
        return;
      }
      const args = input.args && typeof input.args === "object" ? input.args : {};
      const result = await executeTool(`browser_${action}`, args);
      send(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/computer/launch") {
      const input = await bodyJson(req);
      const result = await executeTool("launch_app", { app: safeString(input.app, 30) });
      send(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/tasks/")) {
      const id = url.pathname.split("/").pop();
      const db = await readJson("tasks.json", { items: [] });
      const task = db.items.find(x => x.id === id);
      if (!task) return send(res, 404, { error: "Task not found." });
      send(res, 200, task);
      return;
    }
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
