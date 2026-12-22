import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-6fixes-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { APP_ROOT, ensureStore, readJson, writeJson, logEvent, resolveVenvPython } = await import("../Ultrons.Memory/store/store.mjs");
const { getMemoryDb, bootstrapMemoryDbFromJson, listPersonaActivity, closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { probeOpenAIBase } = await import("../Ultrons.Brain/local-llm/probe.mjs");
const {
  fitCompletionPayloadToContext,
  estimatePayloadTokens,
  executeCompletion,
  requestJsonPost,
  requestJsonStream
} = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { runCentralBrainTurn } = await import("../Ultrons.Brain/orchestrator/central-brain.mjs");
const { CORE_TOOL_DEFINITIONS } = await import("../Ultrons.Brain/orchestrator/core-tools.mjs");
const { buildAgentSystemPrompt } = await import("../Ultrons.Brain/orchestrator/agent-constitution.mjs");
const { AGENT_IDENTITIES, buildAgentPersonaPrompt } = await import("../Ultrons.Brain/orchestrator/agent-identity.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { recordRecoveryOutcome } = await import("../Ultrons.Brain/orchestrator/adaptive-recovery.mjs");
const { ensureAgentSkillCatalog } = await import("../Ultrons.Agents/skill-macros/agent-skills.mjs");
const { retainMemory, recordMemoryFeedback } = await import("../Ultrons.Memory/store/memory-gateway.mjs");

await ensureStore();

test("Problem 1: 2048-ctx discovery, zero-tool casual chat, budget fitting, and HTTP 400 recovery", async () => {
  let postCount = 0;
  const requests = [];
  const srv = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "qwen4-test-2k", context_length: 2048 }] }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const c of req) raw += c.toString("utf8");
    const body = JSON.parse(raw);
    requests.push(body);
    postCount++;
    if (body.model === "qwen4-unprobed-2k" && postCount === 1) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "maximum context length is 2048 tokens, however your messages resulted in at least 2203 tokens" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "ok", object: "chat.completion", created: 1, model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "ঠিক আছে, সব ঠিকভাবে কাজ করছে।" }, finish_reason: "stop" }]
    }));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}/v1`;
    const probe = await probeOpenAIBase(base, { model: "qwen4-test-2k" });
    assert.equal(probe.contextLength, 2048);

    const sampleBody = {
      model: "qwen4-test-2k",
      max_tokens: 896,
      messages: [
        { role: "system", content: "S".repeat(5200) },
        { role: "user", content: "old question" },
        { role: "assistant", content: "old reply" },
        { role: "user", content: "check battery" }
      ],
      tools: [...CORE_TOOL_DEFINITIONS]
    };
    fitCompletionPayloadToContext({ contextLength: 2048 }, sampleBody, 2048);
    assert.ok(estimatePayloadTokens(sampleBody) + sampleBody.max_tokens <= 2048);

    await saveProviderConfig({ mode: "local", local: { apiBase: base, model: "qwen4-test-2k" } });
    const turn = await runCentralBrainTurn({ text: "হ্যালো", personaId: "ULTRON" });
    assert.match(turn.answer, /কাজ করছে/);
    assert.equal(requests[0].tools, undefined, "Casual central-brain chat must send 0 tool schemas");

    // Simulate unprobed local server returning HTTP 400 context overflow -> must compact and retry
    postCount = 0;
    const msg = await executeCompletion(
      { provider: "local", apiBase: base, model: "qwen4-unprobed-2k", apiKey: "local" },
      [{ role: "system", content: "S".repeat(6500) }, { role: "user", content: "hi" }],
      [...CORE_TOOL_DEFINITIONS]
    );
    assert.match(msg.content, /কাজ করছে/);
    assert.equal(postCount, 2, "Must recover from HTTP 400 context overflow via compaction retry");
  } finally {
    srv.close();
  }
});

test("Problem 2 & 3 & 5: Verified postconditions, populated learning tables, and SQLite json_documents store", async () => {
  const legacyStratFile = path.join(tmpDir, "adaptive-strategies.json");
  await fs.writeFile(legacyStratFile, JSON.stringify({
    items: [{ strategyId: "baseline", category: "legacy_mig", attempts: 2, successes: 2, failures: 0 }],
    learnedStrategies: []
  }), "utf8");
  const imported = await readJson("adaptive-strategies.json", { items: [] });
  assert.equal(imported.items[0].category, "legacy_mig", "readJson must transparently migrate legacy disk JSON into SQLite");

  const sentinelEvents = path.join(tmpDir, "events.json");
  const eventsExistedBefore = fsSync.existsSync(sentinelEvents);
  await logEvent("test", "sqlite-only-write");
  assert.equal(fsSync.existsSync(sentinelEvents), eventsExistedBefore, "SQLite-backed runtime writes must not rewrite events.json on disk");

  await writeJson("memory.json", {
    items: [{
      id: "legacy-triple-seed",
      text: "ULTRON runs on Ubuntu Wayland",
      category: "procedural",
      verifiedFix: "Use native socket transport",
      createdAt: "2026-12-21T00:00:00Z"
    }]
  });
  await bootstrapMemoryDbFromJson();
  await ensureAgentSkillCatalog();
  await recordRecoveryOutcome({ strategyId: "baseline", category: "unit_test", success: true });
  const savedMem = await retainMemory({
    text: "User prefers concise Bengali answers",
    category: "personal",
    metadata: { verificationState: "observed", entityKey: "owner" }
  });
  recordMemoryFeedback(savedMem.id, { signal: "helpful", note: "verified_test" });

  const verifiedTool = await executeTool("save_memory", {
    text: "SQLite store verified in test.",
    category: "procedural",
    confidence: 0.9,
    verificationState: "verified"
  }, { personaId: "ULTRON", missionId: "m-6fixes" });
  assert.equal(verifiedTool.execution.verificationStatus, "verified");
  assert.ok(listPersonaActivity({ personaId: "ULTRON", missionId: "m-6fixes", limit: 10 }).some(r => r.status === "verified"));

  const db = getMemoryDb();
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM json_documents").get().c >= 2);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM skills").get().c >= 5);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM strategy_outcomes").get().c >= 2);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM memory_triples").get().c >= 1);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM memory_feedback").get().c >= 1);
});

test("Problem 4: Pre-aborted & ECONNRESET HTTP ClientRequest does not crash & stale ultron-*.sock files are reaped", async () => {
  const srv = http.createServer((_req, res) => {
    setTimeout(() => res.socket?.destroy(), 20);
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const endpointUrl = `http://127.0.0.1:${srv.address().port}/v1/chat/completions`;
    const ac = new AbortController();
    ac.abort(new Error("pre-aborted test"));

    // Both must reject cleanly instead of emitting unhandled 'error' ECONNRESET on ClientRequest._destroy
    await assert.rejects(() => requestJsonPost(endpointUrl, {}, "{}", 2000, ac.signal));
    await assert.rejects(() => requestJsonStream(endpointUrl, {}, "{}", 2000, () => {}, ac.signal));
    // Live socket reset mid-request must also reject cleanly without crashing Node
    await assert.rejects(() => requestJsonPost(endpointUrl, {}, "{}", 2000, null));
  } finally {
    srv.close();
  }

  const sockDir = await fs.mkdtemp(path.join(tmpDir, "socks-"));
  const deadSock = path.join(sockDir, "ultron-deadbeef.sock");
  // Spawn + SIGKILL a tiny listener so a real unlinked-free S_IFSOCK inode remains on disk.
  spawnSync(process.execPath, [
    "-e",
    `const net = require("node:net"); const s = net.createServer().listen(${JSON.stringify(deadSock)}, () => process.kill(process.pid, "SIGKILL"));`
  ], { stdio: "ignore" });
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(deadSock, old, old);

  const { LINUX_AGENT_EXE } = await import("../Ultrons.Execution/desktop/native-client.mjs");
  const proc = spawn(LINUX_AGENT_EXE, ["--stdio"], {
    env: { ...process.env, XDG_RUNTIME_DIR: sockDir, ULTRON_DATA_DIR: path.join(tmpDir, "sock-data"), ULTRON_DISABLE_UNIX_SOCKET: "0" },
    stdio: ["pipe", "pipe", "pipe"]
  });
  try {
    const reply = await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error("ultron_agent timeout")), 5000);
      proc.stdout.once("data", chunk => { clearTimeout(tm); resolve(JSON.parse(chunk.toString().trim().split("\n")[0])); });
      proc.stdin.write(JSON.stringify({ id: 1, cmd: "nervous_status" }) + "\n");
    });
    assert.equal(reply.ok, true);
    assert.equal(fsSync.existsSync(deadSock), false, "dead ultron-*.sock must be reaped");
    assert.equal(fsSync.existsSync(reply.tier1?.unixSocket), true, "live socket must stay active");
  } finally {
    try { proc.stdin.end(); proc.kill(); } catch {}
  }
});

test("Problem 6: Persona communicationStyle & constitution enforce concise user-facing reply length contract", () => {
  const ul = buildAgentSystemPrompt(buildAgentPersonaPrompt("ULTRON", { compact: false }), "", { personaId: "ULTRON" });
  const comp = buildAgentSystemPrompt(buildAgentPersonaPrompt("ULTRON", { compact: true }), "", { compact: true, personaId: "ULTRON" });
  assert.match(ul, /REPLY INTENT & LENGTH CONTRACT/i);
  assert.match(comp, /INTENT & LENGTH CONTRACT/i);
  assert.ok(comp.length <= 2100, `Compact ULTRON prompt expected <=2100 chars, got ${comp.length}`);
  for (const id of Object.keys(AGENT_IDENTITIES)) {
    assert.match(AGENT_IDENTITIES[id].communicationStyle, /1–3 short sentences/);
  }
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  assert.ok(fsSync);
});
