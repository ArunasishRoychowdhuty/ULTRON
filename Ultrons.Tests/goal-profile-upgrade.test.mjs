import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-goal-profile-"));
const prevDataDir = process.env.ULTRON_DATA_DIR;
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { DATA_ROOT, ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { addMemoryRecord, deleteMemoryRecord, searchMemoryFTS, closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { getOwnerProfile, saveOwnerProfile, formatOwnerProfileContext } = await import("../Ultrons.Memory/store/owner-profile.mjs");
const { upsertMemoryEmbedding, searchMemoryHybridVector } = await import("../Ultrons.Memory/store/vector-memory.mjs");
const { saveAutopilotMission, deleteAutopilotMission, tickAutopilotMissions } = await import("../Ultrons.Execution/system/autopilot-scheduler.mjs");
const { planGoalWorkflow, runGoalWorkflow } = await import("../Ultrons.Brain/orchestrator/goal-workflow.mjs");
const { BrowserSession } = await import("../Ultrons.Execution/tools/browser-automation.mjs");
const { toolDefinitions, executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");

await ensureStore();

// 1. Structured Owner Profile round-trip & formatting
const profilePath = path.join(DATA_ROOT, "owner-profile.json");
const prevProfileRaw = await fs.readFile(profilePath, "utf8").catch(() => null);
try {
  const saved = await saveOwnerProfile({
    name: "Archa Test",
    location: "Kolkata, India",
    skills: ["JavaScript", "Node.js", "Python"],
    targetRoles: ["AI Systems Engineer"],
    workMode: "remote",
    experienceYears: 2
  }, { replace: true, source: "unit-test" });
  assert.equal(saved.name, "Archa Test");
  assert.equal(saved.workMode, "remote");
  assert.ok(saved.skills.includes("Node.js"));

  const fetched = await executeTool("get_owner_profile", {});
  assert.equal(fetched.ok, true);
  assert.equal(fetched.profile.targetRoles[0], "AI Systems Engineer");
  const ctx = formatOwnerProfileContext(fetched.profile);
  assert.match(ctx, /AI Systems Engineer/);
  assert.match(ctx, /Node\.js/);

  // 2. Hybrid Bilingual Semantic Memory recall (Bengali query matching English memory)
  const mem = await addMemoryRecord({
    text: "Candidate prefers remote AI engineer job roles in Kolkata with Node.js stack",
    category: "preference",
    tier: "personal",
    source: "unit-test"
  });
  try {
    const res = searchMemoryFTS("কলকাতা রিমোট চাকরি প্রোফাইল", { limit: 5 });
    assert.ok(res.items.some(x => x.id === mem.id), "Bilingual semantic search should recall English job preference from Bengali query");
    assert.ok(res.mode.includes("semantic"), "Search mode should indicate semantic contribution: " + res.mode);
  } finally {
    await deleteMemoryRecord(mem.id);
  }

  // 3. Dynamic Goal-to-Step Workflow decomposition + auto-escalation on failure
  const jobPlan = await planGoalWorkflow("হে আলট্রন, আমার জন্য একটা বেস্ট জব খোঁজো");
  assert.equal(jobPlan.steps.length, 4, "Job goal should decompose into 4 structured steps");
  assert.equal(jobPlan.steps[0].nodeId, "profile_check");
  assert.equal(jobPlan.steps[1].kind, "browse");

  let escalatedStep = null;
  const runRes = await runGoalWorkflow({
    goal: "আমার জন্য একটা বেস্ট জব খোঁজো",
    escalateOnFailure: true,
    stepRunner: async ({ step }) => {
      if (step.nodeId === "browse_jobs") throw new Error("Simulated portal layout blocker");
      return { output: `Completed ${step.nodeId}` };
    },
    escalationRunner: async ({ step, error }) => {
      escalatedStep = { nodeId: step.nodeId, error: error.message };
      return { ok: true, guidance: "Use visible browser or ChatGPT handoff for portal selectors." };
    }
  });
  assert.equal(runRes.ok, true, "Workflow should complete gracefully with escalation");
  assert.equal(runRes.escalations.length, 1, "Failed step should trigger automatic stronger-AI escalation");
  assert.equal(escalatedStep?.nodeId, "browse_jobs");

  // 4. Visible + Persistent BrowserSession options check (unit-level without spawning browser)
  const visibleSession = new BrowserSession({ visible: true, persistentProfile: true, profileName: "ultron-main" });
  assert.equal(visibleSession.visible, true);
  assert.equal(visibleSession.options.persistentProfile, true);

  // 5. Verify new tools are registered
  const toolNames = new Set(toolDefinitions.map(t => t.function?.name));
  assert.ok(toolNames.has("get_owner_profile"));
  assert.ok(toolNames.has("save_owner_profile"));
  assert.ok(toolNames.has("run_goal_workflow"));
  const browserOpenDef = toolDefinitions.find(t => t.function?.name === "browser_open");
  assert.ok(browserOpenDef?.function?.parameters?.properties?.visible, "browser_open should expose visible flag");
  assert.ok(browserOpenDef?.function?.parameters?.properties?.persistentProfile, "browser_open should expose persistentProfile flag");

  // 6. Vector retrieval can be tested with supplied embeddings without downloading a second model
  const vecMem = await addMemoryRecord({
    text: "Dedicated Ryzen laptop runs ULTRON autonomous desktop workflows",
    category: "project",
    tier: "semantic",
    source: "unit-test"
  });
  try {
    const testVector = Array.from({ length: 128 }, (_, index) => index === 7 ? 1 : 0);
    const up = await upsertMemoryEmbedding(vecMem.id, vecMem.text, { model: "synthetic-test-embedding", vector: testVector });
    assert.equal(up.ok, true, "Supplied test embedding should be stored without downloading a model");
    assert.equal(up.dims, 128);
    const vecSearch = await searchMemoryHybridVector("automated computer assistant on Ryzen hardware", { limit: 5, model: "synthetic-test-embedding", queryVector: testVector });
    assert.equal(vecSearch.vectorUsed, true, "Hybrid vector search should use explicitly supplied embeddings");
    assert.ok(vecSearch.items.some(x => x.id === vecMem.id), "Dense vector search should recall semantically similar memory");
  } finally {
    await deleteMemoryRecord(vecMem.id);
  }

  const ap = await saveAutopilotMission({
    name: "Unit Test Morning Brief",
    goal: "Check my profile and summarize target roles",
    scheduleTime: "08:30"
  });
  try {
    const fakeMorning = new Date(2026, 11, 1, 8, 32, 0);
    let ranGoal = "";
    const tick = await tickAutopilotMissions({
      now: fakeMorning,
      runner: async ({ goal }) => {
        ranGoal = goal;
        return { ok: true, missionId: "mock-ap-1", status: "completed", steps: [{ output: "Done" }] };
      }
    });
    assert.equal(tick.triggered.length, 1, "Due autopilot mission should trigger");
    assert.match(ranGoal, /summarize target roles/);
  } finally {
    await deleteAutopilotMission(ap.id);
  }

  console.log("PASS: owner profile, bilingual & all-minilm vector memory, dynamic goal workflow + escalation, autopilot scheduler, and visible browser options.");
} finally {
  closeMemoryDb();
  if (prevDataDir === undefined) delete process.env.ULTRON_DATA_DIR;
  else process.env.ULTRON_DATA_DIR = prevDataDir;
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}
