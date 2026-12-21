import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempData = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-central-brain-"));
process.env.ULTRON_DATA_DIR = tempData;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, recordTaskTrace, recordPersonaActivity } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { retainAgentMemory, retrieveMemoryContext } = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { recordAgentChatTurn, getSharedPersonaActivity } = await import("../Ultrons.Brain/runtime/conversation-store.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { buildAgentPersonaPrompt } = await import("../Ultrons.Brain/orchestrator/agent-identity.mjs");
const {
  getPrimaryAgentPolicy
} = await import("../Ultrons.Brain/orchestrator/agent-registry.mjs");
const {
  selectCentralPersona,
  resolveCentralPersona,
  runCentralBrainTurn,
  getCentralBrainArchitectureStatus
} = await import("../Ultrons.Brain/orchestrator/central-brain.mjs");

await ensureStore();

test("Central Brain chooses a persona profile without creating another executor", () => {
  assert.equal(selectCentralPersona("Ubuntu Wi-Fi and desktop volume check").personaId, "JARVIS");
  assert.equal(selectCentralPersona("Fix this JavaScript bug and run tests").personaId, "FRIDAY");
  assert.equal(selectCentralPersona("Research the latest Qwen architecture papers").personaId, "MAYA");
  assert.equal(selectCentralPersona("আমার দৈনিক রুটিনটা সাজিয়ে দাও").personaId, "PRERONA");
  assert.equal(selectCentralPersona("Ubuntu-তে app চালিয়ে project code test করো").personaId, "ULTRON");
  assert.equal(selectCentralPersona("Switch to Maya and research this").personaId, "MAYA");
  assert.equal(selectCentralPersona("Switch to Friday").wakeOnly, true);

  const state = getCentralBrainArchitectureStatus();
  assert.equal(state.decisionOwner, "ULTRON");
  assert.equal(state.primaryBrainCount, 1);
  assert.equal(state.distinctPersonaIdentities, true);
  assert.equal(state.personaSpecificSkillsAndTools, true);
  assert.equal(state.separatePersonaLlmInstances, false);
  assert.equal(state.separatePersonaExecutors, false);
  assert.deepEqual(state.sharedMemoryReadableBy, ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"]);
});

test("Non-explicit Central Brain routing invokes the same-model classifier before selecting a persona", async () => {
  let observedOptions = null;
  const selected = await resolveCentralPersona("Check the Ubuntu setup and fix the project build", {
    activePersona: "ULTRON",
    classifier: async (_text, options) => {
      observedOptions = options;
      return { agentId: "FRIDAY", stage: "llm_classifier", confidence: 0.91, reason: "model_selected" };
    }
  });
  assert.equal(observedOptions.forceLlm, true);
  assert.equal(observedOptions.useLlm, true);
  assert.equal(selected.personaId, "FRIDAY");
  assert.equal(selected.stage, "llm_classifier");

  let explicitClassifierCalled = false;
  const explicit = await resolveCentralPersona("Fix the code", {
    explicitPersona: "MAYA",
    classifier: async () => { explicitClassifierCalled = true; return { agentId: "FRIDAY" }; }
  });
  assert.equal(explicit.personaId, "MAYA");
  assert.equal(explicitClassifierCalled, false, "explicit persona calls must not be overridden by auto-routing");
});

test("Each persona receives a separate tool allowlist without the legacy shared fast-OS floor", () => {
  const policies = Object.fromEntries(
    ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"].map(id => [
      id,
      new Set(getPrimaryAgentPolicy(id, { includeFastOsTools: false, centralBrainMode: true }).allowedTools)
    ])
  );

  assert.ok(policies.JARVIS.has("linux_system_action"));
  assert.ok(policies.JARVIS.has("linux_uia_action"));
  assert.ok(!policies.JARVIS.has("browser_open"));
  assert.ok(!policies.JARVIS.has("patch_workspace_file"));

  assert.ok(policies.MAYA.has("web_research"));
  assert.ok(policies.MAYA.has("browser_open"));
  assert.ok(!policies.MAYA.has("run_shell_command"));
  assert.ok(!policies.MAYA.has("linux_system_action"));

  assert.ok(policies.FRIDAY.has("patch_workspace_file"));
  assert.ok(policies.FRIDAY.has("run_build_test_loop"));
  assert.ok(!policies.FRIDAY.has("browser_open"));
  assert.ok(!policies.FRIDAY.has("linux_mouse"));

  assert.ok(policies.PRERONA.has("schedule_personal_routine"));
  assert.ok(policies.PRERONA.has("linux_user_files"));
  assert.ok(!policies.PRERONA.has("run_shell_command"));
  assert.ok(!policies.PRERONA.has("browser_open"));

  assert.ok(policies.ULTRON.has("mission_status"));
  assert.ok(!policies.ULTRON.has("delegate_agent_task"));
  assert.ok(!policies.ULTRON.has("run_shell_command"));
});

test("Every persona turn uses one model with its distinct identity pack, shared memory and shared activity context", async () => {
  await retainAgentMemory("MAYA", {
    tier: "semantic",
    text: "MAYA_SHARED_MEMORY_CANARY: official API documentation found for cross-persona lookup.",
    metadata: { confidence: 0.9, verificationState: "verified" }
  });
  await retainAgentMemory("JARVIS", {
    tier: "episodic",
    text: "JARVIS_SHARED_MEMORY_CANARY: CPU temperature checked and system health was normal.",
    metadata: { confidence: 0.9, verificationState: "observed" }
  });
  recordAgentChatTurn({
    agentId: "MAYA",
    userText: "Research the official API docs.",
    assistantText: "MAYA completed the official API documentation research."
  });
  recordTaskTrace({
    agentId: "JARVIS",
    taskId: "jarvis_thermal_check",
    inputSummary: "Check Ubuntu CPU temperature",
    outputSummary: "CPU temperature 48C; status normal",
    verification: { ok: true }
  });

  const sharedRecall = await retrieveMemoryContext("", {
    memoryScope: "global",
    useDenseEmbeddings: false,
    includeProfile: false,
    limit: 50
  });
  const sharedTexts = sharedRecall.memories.map(memory => memory.text);
  assert.ok(sharedTexts.some(value => value.includes("MAYA_SHARED_MEMORY_CANARY")));
  assert.ok(sharedTexts.some(value => value.includes("JARVIS_SHARED_MEMORY_CANARY")));

  recordPersonaActivity({
    personaId: "MAYA",
    missionId: "shared-activity-test",
    taskId: "maya-docs-tool",
    activityType: "tool_finished",
    toolName: "web_research",
    inputSummary: "Search official API docs",
    outputSummary: "Official docs found",
    status: "verified",
    verification: { status: "verified", ok: true },
    metadata: { source: "test" }
  });
  const activity = getSharedPersonaActivity({ turnsPerPersona: 1, taskLimit: 10, activityLimit: 20 });
  assert.ok(activity.recentTurns.some(turn => turn.personaId === "MAYA" && turn.result.includes("official API")));
  assert.ok(activity.recentTasks.some(task => task.personaId === "JARVIS" && task.taskId === "jarvis_thermal_check"));
  assert.ok(activity.recentActivity.some(item => item.personaId === "MAYA" && item.tool === "web_research" && item.status === "verified"));

  let received = null;
  const result = await runCentralBrainTurn({
    text: "Review the code and run tests",
    personaId: "FRIDAY",
    workspace: "sample-project",
    requestId: "central-brain-test",
    assistantRunner: async args => {
      received = args;
      return {
        answer: "Code review completed by the ULTRON central loop.",
        provider: "mock",
        model: "mock-single-brain",
        transcript: []
      };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.agent, "FRIDAY");
  assert.equal(result.decisionOwner, "ULTRON");
  assert.equal(result.activePersona, "FRIDAY");
  assert.equal(result.memoryScope, "global");
  assert.equal(received.role, "orchestrator");
  assert.equal(received.agentId, null);
  assert.equal(received.centralBrainMode, true);
  assert.equal(received.personaId, "FRIDAY");
  assert.equal(received.memoryScopeOverride, "global");
  assert.match(received.runtimeContext, /ACTIVE PERSONA FOR THIS TURN: FRIDAY/i);
  assert.match(received.runtimeContext, /MAYA.*official API documentation research/i);
  assert.match(received.runtimeContext, /JARVIS.*jarvis_thermal_check/i);
  assert.match(received.runtimeContext, /No active or paused mission|active mission/i);
  const fridayIdentity = buildAgentPersonaPrompt("FRIDAY");
  assert.match(fridayIdentity, /You are FRIDAY/);
  assert.match(fridayIdentity, /distinct identities/i);
  assert.match(fridayIdentity, /shared memory/i);
  assert.doesNotMatch(fridayIdentity, /You are still ULTRON/i);
  assert.ok(sharedRecall.memories.length >= 2);
  assert.equal(sharedRecall.retrieval.memoryScope, "global");
});

test("Central persona memory writes are global and retain author attribution", async () => {
  const saved = await executeTool("save_memory", {
    text: "CENTRAL_MEMORY_SAVE_CANARY: Maya verified the official API parameter name.",
    category: "project",
    confidence: 0.93,
    verificationState: "verified",
    entityKey: "shared-memory-test"
  }, {
    actorRole: "agent:MAYA",
    centralBrainMode: true,
    personaId: "MAYA"
  });

  assert.equal(saved.saved, true);
  assert.equal(saved.accessScope, "global");
  assert.equal(saved.metadata?.provenance?.authorPersona, "MAYA");
  assert.equal(saved.metadata?.provenance?.sharedAcrossPersonas, true);

  const visibleToAll = await retrieveMemoryContext("CENTRAL_MEMORY_SAVE_CANARY", {
    memoryScope: "global",
    useDenseEmbeddings: false,
    includeProfile: false,
    limit: 20
  });
  const record = visibleToAll.memories.find(memory => memory.text.includes("CENTRAL_MEMORY_SAVE_CANARY"));
  assert.ok(record, "A memory written by MAYA must be discoverable in the shared store.");
  assert.equal(record.metadata.accessScope, "global");
  assert.equal(record.metadata.provenance.authorPersona, "MAYA");
  assert.ok(record.tags.includes("agent:maya"));
  assert.ok(record.tags.includes("shared-persona-memory"));

  const fridaySearch = await executeTool("search_memory", {
    query: "MAYA_SHARED_MEMORY_CANARY"
  }, {
    actorRole: "agent:FRIDAY",
    centralBrainMode: true,
    personaId: "FRIDAY"
  });
  assert.ok(
    fridaySearch.some(memory => memory.text.includes("MAYA_SHARED_MEMORY_CANARY")),
    "FRIDAY must read legacy MAYA-scoped memories through the shared Brain memory path."
  );
});

test("Central Brain dry-run never invokes the LLM or execution tools", async () => {
  let called = false;
  const result = await runCentralBrainTurn({
    text: "Open the terminal",
    personaId: "JARVIS",
    dryRun: true,
    assistantRunner: async () => { called = true; throw new Error("must not run"); }
  });
  assert.equal(result.dryRun, true);
  assert.equal(result.decisionOwner, "ULTRON");
  assert.equal(result.activePersona, "JARVIS");
  assert.equal(called, false);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tempData, { recursive: true, force: true });
});
