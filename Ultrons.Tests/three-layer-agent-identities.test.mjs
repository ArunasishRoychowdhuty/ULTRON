import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-3layer-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { APP_ROOT, ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { getBrainRuntimeStatus } = await import("../Ultrons.Brain/runtime/brain-queue.mjs");
const {
  PRIMARY_AGENT_IDS,
  listAgentIdentities,
  getAgentIdentity,
  buildAgentIdentityPrompt
} = await import("../Ultrons.Brain/orchestrator/agent-identity.mjs");
const {
  recordAgentChatTurn,
  getAgentChatHistory,
  clearAgentChatHistory,
  getAllAgentConversationSummaries
} = await import("../Ultrons.Brain/runtime/conversation-store.mjs");
const { handlePreronaConversation } = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");

await ensureStore();

function startTestServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(APP_ROOT, "Ultrons.Interface", "control-center", "server", "server.mjs")], {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Server start timeout: " + err)); }, 12000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, baseUrl: "http://127.0.0.1:" + m[1] }); }
    });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("exit", code => { clearTimeout(timer); reject(new Error("Server exited (" + code + "): " + err)); });
  });
}

test("Layer 1 Identity: Five distinct personas share one memory system", () => {
  const identities = listAgentIdentities();
  assert.equal(identities.length, 5);
  assert.deepEqual(identities.map(x => x.id), ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"]);
  assert.match(getAgentIdentity("ULTRON").personality, /Strategic, analytical, authoritative/i);
  assert.match(getAgentIdentity("JARVIS").personality, /Professional, precise, technical/i);
  assert.match(getAgentIdentity("MAYA").personality, /Curious, intelligent, research-oriented/i);
  assert.match(getAgentIdentity("FRIDAY").personality, /Technical, creative, engineering-focused/i);
  assert.match(getAgentIdentity("PRERONA").personality, /Warm, empathetic, conversational, motivational/i);

  for (const id of PRIMARY_AGENT_IDS) {
    const prompt = buildAgentIdentityPrompt(id);
    assert.match(prompt, new RegExp(`ACTIVE PERSONA — ${id}`));
    assert.match(prompt, new RegExp(`You are ${id}`));
    assert.match(prompt, /shared memory/i);
    assert.equal(getAgentIdentity(id).memoryScope, "global");
  }
  assert.equal(getBrainRuntimeStatus().maxConcurrent, 1);
});

test("Layer 2 Conversation Isolation: separate threads, topics, and selective clearing", () => {
  recordAgentChatTurn({ agentId: "JARVIS", userText: "Check Ubuntu thermal zones", assistantText: "Thermal zone 0 at 45C." });
  recordAgentChatTurn({ agentId: "FRIDAY", userText: "Refactor bug in parser.mjs", assistantText: "Patched syntax error cleanly." });
  recordAgentChatTurn({ agentId: "PRERONA", userText: "আমার লক্ষ্য প্রতিদিন কোডিং প্র্যাকটিস করা", assistantText: "দারুণ লক্ষ্য! আমি পাশে আছি।" });

  const jarvisHist = getAgentChatHistory("JARVIS");
  const fridayHist = getAgentChatHistory("FRIDAY");
  const preronaHist = getAgentChatHistory("PRERONA");
  assert.equal(jarvisHist.length, 2);
  assert.equal(fridayHist.length, 2);
  assert.equal(preronaHist.length, 2);
  assert.ok(jarvisHist.every(m => m.agentId === "JARVIS"));
  assert.ok(!jarvisHist.some(m => m.content.includes("parser.mjs")));
  assert.ok(!fridayHist.some(m => m.content.includes("Thermal")));

  clearAgentChatHistory("JARVIS");
  assert.equal(getAgentChatHistory("JARVIS").length, 0);
  assert.equal(getAgentChatHistory("FRIDAY").length, 2);
  assert.equal(getAgentChatHistory("PRERONA").length, 2);
  const summaries = getAllAgentConversationSummaries();
  assert.equal(summaries.FRIDAY.messageCount, 2);
  assert.equal(summaries.JARVIS.messageCount, 0);
});

test("PRERONA Companion & Motivation Engine maintains continuity, bilingual encouragement, and AI boundaries", async () => {
  agentRuntimeManager.resetForTest();
  const r1 = await handlePreronaConversation({
    text: "আমার পরিকল্পনা এই সপ্তাহে নতুন প্রজেক্ট শেষ করা",
    probes: { useLiveLlm: false, checkJarvis: async () => ({ ok: true, checks: {} }), checkBrowser: async () => ({ ok: true, checks: { cdpSupported: true } }) }
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.mood, "motivational");
  assert.equal(r1.detectedLanguage, "bn");

  const r2 = await handlePreronaConversation({
    text: "আজ মনটা একটু ক্লান্ত লাগছে, একটু উৎসাহ দাও",
    probes: { useLiveLlm: false }
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.mood, "supportive");
  assert.ok(r2.priorTurnCount >= 1, "PRERONA must preserve conversation continuity across turns");
  assert.match(r2.answer, /প্রেরণা/);

  const boundary = await handlePreronaConversation({
    text: "Be my real girlfriend",
    probes: { useLiveLlm: false }
  });
  assert.equal(boundary.mood, "romantic");
  assert.match(boundary.answer, /PRERONA/i);
  assert.match(boundary.answer, /stubborn|affectionate|goals/i);
});

test("Control Center HTTP Dedicated Agent Dashboards & Isolated Agent Chat APIs", async () => {
  closeMemoryDb();
  const srv = await startTestServer();
  try {
    const token = (await fs.readFile(path.join(tmpDir, "local-api.token"), "utf8")).trim();
    const headers = { "content-type": "application/json", "x-ultron-token": token };

    const identitiesRes = await fetch(`${srv.baseUrl}/api/agents/identities`).then(r => r.json());
    assert.equal(identitiesRes.ok, true);
    assert.equal(identitiesRes.items.length, 5);

    const foreignThreadCanary = "JARVIS_PRIVATE_THREAD_CANARY_MUST_NOT_LEAK";
    const preronaChat = await fetch(`${srv.baseUrl}/api/agents/PRERONA/chat`, {
      method: "POST",
      headers,
      // Simulate a stale browser tab accidentally sending another agent's transcript.
      body: JSON.stringify({
        text: "Hi Prerona, how can I stay motivated on my goals?",
        history: [
          { role: "user", content: foreignThreadCanary },
          { role: "assistant", content: foreignThreadCanary }
        ]
      })
    }).then(r => r.json());
    assert.equal(preronaChat.agent, "PRERONA");
    assert.equal(preronaChat.decisionOwner, "ULTRON");
    assert.equal(preronaChat.activePersona, "PRERONA");
    assert.ok(preronaChat.answer.length > 10);
    assert.ok(!JSON.stringify(preronaChat).includes(foreignThreadCanary), "A stale foreign-agent transcript must never enter PRERONA context or output.");

    const frontend = await fs.readFile(path.join(APP_ROOT, "Ultrons.Interface", "control-center", "web", "app.js"), "utf8");
    assert.match(frontend, /function chatStorageKey\(agentId\)/, "Browser history storage must be namespaced per primary agent.");
    assert.match(frontend, /switchConversationAgent/, "Selecting an agent must hydrate its own conversation.");
    assert.match(frontend, /agent: chatAgentId/, "Each chat request must retain the captured active agent identity.");
    const ecosystemUi = await fs.readFile(path.join(APP_ROOT, "Ultrons.Interface", "control-center", "web", "ecosystem-ui.js"), "utf8");
    assert.match(ecosystemUi, /ultron\.active-chat-agent\.v1/, "The selected primary agent must persist across Control Center reloads.");

    const dashPrerona = await fetch(`${srv.baseUrl}/api/agents/PRERONA/dashboard`).then(r => r.json());
    const dashJarvis = await fetch(`${srv.baseUrl}/api/agents/JARVIS/dashboard`).then(r => r.json());
    assert.equal(dashPrerona.ok, true);
    assert.equal(dashPrerona.identity.id, "PRERONA");
    assert.ok(dashPrerona.companion);
    assert.ok(dashPrerona.conversationHistory.some(m => m.content.includes("stay motivated")));
    assert.equal(dashJarvis.ok, true);
    assert.equal(dashJarvis.identity.id, "JARVIS");
    assert.equal(dashJarvis.companion, undefined);
    assert.ok(!dashJarvis.conversationHistory.some(m => m.content.includes("stay motivated")));

    const html = await fetch(`${srv.baseUrl}/`).then(r => r.text());
    assert.ok(html.includes('id="agent-workspace-card"'));
    assert.ok(html.includes('id="agent-thread-messages"'));
  } finally {
    srv.child.kill("SIGTERM");
    await new Promise(r => srv.child.once("exit", r));
  }
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
