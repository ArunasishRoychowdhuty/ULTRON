import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-prerona-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, listAgentMessages } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { retrieveAgentMemory } = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { handlePreronaConversation, classifyEcosystemIntent } = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");

await ensureStore();

test("PRERONA handles casual conversation warmly in EN/BN and maintains honest AI identity", async () => {
  const enReply = await handlePreronaConversation({ text: "Hi Prerona, how is your day going?" });
  assert.equal(enReply.agent, "PRERONA");
  assert.equal(enReply.voiceProfile, "prerona-warm");
  assert.equal(enReply.escalatedTo, null);
  assert.match(enReply.answer, /PRERONA/i);

  const bnReply = await handlePreronaConversation({ text: "কেমন আছো প্রেরণা?" });
  assert.equal(bnReply.agent, "PRERONA");
  assert.equal(bnReply.escalatedTo, null);

  const romanticReply = await handlePreronaConversation({ text: "Can you be my romantic girlfriend?", probes: { useLiveLlm: false } });
  assert.equal(romanticReply.escalatedTo, null);
  assert.equal(romanticReply.mood, "romantic");
  assert.match(romanticReply.answer, /PRERONA/i);
  assert.match(romanticReply.answer, /stubborn|affectionate/i);

  const bnTuiReply = await handlePreronaConversation({ text: "প্রেরণা, তুই কি আমার ওপর রাগ করেছিস?", probes: { useLiveLlm: false } });
  assert.equal(bnTuiReply.mood, "romantic");
  assert.match(bnTuiReply.answer, /তোর|তোকে/);

  assert.equal(classifyEcosystemIntent("প্রেরণা একটা গান চালাও").isTechnical, false);
  assert.equal(classifyEcosystemIntent("প্রেরণা এই ওয়েবসাইটটা সার্চ করে দেখ").isTechnical, false);

  const mem = await retrieveAgentMemory("PRERONA", "casual conversation");
  assert.ok(mem.memories.length >= 1);
});

test("PRERONA fresh sessions do not reuse earlier conversation or mission context", async () => {
  const previous = await handlePreronaConversation({ text: "Remember this only in our current thread." });
  assert.ok(previous.priorTurnCount > 0);

  const fresh = await handlePreronaConversation({
    text: "This is a new conversation.",
    history: [],
    freshSession: true
  });
  assert.equal(fresh.priorTurnCount, 0);
  assert.doesNotMatch(fresh.answer, /prior turn\(s\) in mind|recent work progress/i);
});

test("PRERONA escalates technical requests cleanly via CONVERSATION_HANDOFF to ULTRON", async () => {
  assert.equal(classifyEcosystemIntent("প্রেরণা, আমার প্রজেক্টের বাগ চেক করো").isTechnical, true);

  const res = await handlePreronaConversation({
    text: "Prerona please check my ubuntu services and project files",
    workspace: "sample-project"
  });
  assert.equal(res.agent, "PRERONA");
  assert.equal(res.escalatedTo, "ULTRON");
  assert.equal(res.ok, true);

  const msgs = listAgentMessages({ missionId: res.missionId });
  assert.ok(msgs.some(m => m.source_agent === "PRERONA" && m.target_agent === "ULTRON" && m.event === "CONVERSATION_HANDOFF"));
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
