import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-agent-message-consumer-"));
process.env.ULTRON_DATA_DIR = tmpDir;
const previousMessageMode = process.env.ULTRON_AUTONOMOUS_MESSAGES;
process.env.ULTRON_AUTONOMOUS_MESSAGES = "1";

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, listAgentMessages } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");
const { publishAgentMessage } = await import("../Ultrons.Brain/runtime/agent-event-bus.mjs");

await ensureStore();
agentRuntimeManager.resetForTest();
agentRuntimeManager.initAgentMemoryConnections();
agentRuntimeManager.startAgentEventListeners();

function waitForMessage(predicate, timeoutMs = 2500) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const found = listAgentMessages({ limit: 100 }).find(predicate);
      if (found) return resolve(found);
      if (Date.now() - started >= timeoutMs) return reject(new Error("Timed out waiting for autonomous agent message response."));
      setTimeout(poll, 25);
    };
    poll();
  });
}

test("MESSAGE is consumed, processed by the recipient agent, and answered exactly once", async () => {
  const jarvis = agentRuntimeManager.getAgent("JARVIS");
  let calls = 0;
  jarvis.messageTurnRunner = async ({ agentId, text, priority, maxRounds }) => {
    calls += 1;
    assert.equal(agentId, "JARVIS");
    assert.equal(priority, "background");
    assert.equal(maxRounds, 4);
    assert.match(text, /Internal message from ULTRON/);
    assert.match(text, /Check the desktop status/);
    return { answer: "Desktop status checked: session is ready." };
  };

  const incoming = publishAgentMessage({
    id: "message-consumer-once-001",
    mission_id: "message-consumer-test",
    source_agent: "ULTRON",
    target_agent: "JARVIS",
    event: "MESSAGE",
    status: "sent",
    payload: { message: "Check the desktop status and report back." }
  });
  assert.equal(incoming.id, "message-consumer-once-001");

  const reply = await waitForMessage(m => m.source_agent === "JARVIS" && m.target_agent === "ULTRON" && m.payload?.inReplyTo === incoming.id);
  assert.equal(reply.status, "replied");
  assert.equal(reply.payload.autoResponse, true);
  assert.equal(reply.payload.message, "Desktop status checked: session is ready.");

  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(calls, 1, "auto-response messages must not trigger a reply loop");
  assert.equal(jarvis.processedMessageCount, 1);
  assert.equal(jarvis.failedMessageCount, 0);
});

test("TASK_ASSIGNED remains owned by the explicit delegation runner and is not double-executed by message consumer", async () => {
  const friday = agentRuntimeManager.getAgent("FRIDAY");
  let calls = 0;
  friday.messageTurnRunner = async () => {
    calls += 1;
    return { answer: "unexpected" };
  };

  publishAgentMessage({
    id: "message-consumer-task-assigned-001",
    mission_id: "message-consumer-task-test",
    source_agent: "ULTRON",
    target_agent: "FRIDAY",
    event: "TASK_ASSIGNED",
    status: "running",
    payload: { objective: "Run tests" }
  });
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(calls, 0, "delegate_agent_task already executes TASK_ASSIGNED explicitly");
  assert.equal(friday.messageQueue.length, 0);
});

test("failed message turn returns a bounded failure response rather than silently dropping the message", async () => {
  const maya = agentRuntimeManager.getAgent("MAYA");
  maya.messageTurnRunner = async () => {
    throw new Error("test provider unavailable");
  };

  const incoming = publishAgentMessage({
    id: "message-consumer-failure-001",
    mission_id: "message-consumer-failure-test",
    source_agent: "ULTRON",
    target_agent: "MAYA",
    event: "CONVERSATION_HANDOFF",
    status: "sent",
    payload: { message: "Summarize this research handoff." }
  });
  const reply = await waitForMessage(m => m.source_agent === "MAYA" && m.target_agent === "ULTRON" && m.payload?.inReplyTo === incoming.id);
  assert.equal(reply.status, "failed");
  assert.match(reply.payload.message, /test provider unavailable/i);
  assert.equal(reply.payload.autoResponse, true);
  assert.equal(maya.failedMessageCount, 1);
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  if (previousMessageMode === undefined) delete process.env.ULTRON_AUTONOMOUS_MESSAGES;
  else process.env.ULTRON_AUTONOMOUS_MESSAGES = previousMessageMode;
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
