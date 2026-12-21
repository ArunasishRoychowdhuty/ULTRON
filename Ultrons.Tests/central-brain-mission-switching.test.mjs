import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempData = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-central-mission-"));
process.env.ULTRON_DATA_DIR = tempData;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, listTaskTraces, listPersonaActivity } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { createMission, updateMissionStatus } = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/mode-store.mjs");

await ensureStore();

function createMockModelServer() {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "mock-central-single-brain", object: "model" }] }));
      return;
    }
    if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk.toString("utf8");
    const body = JSON.parse(raw);
    requests.push(body);
    const allText = (body.messages || []).map(m => String(m.content || "")).join("\n");
    let answer;
    if (allText.includes("ULTRON CENTRAL MISSION PLANNER")) {
      answer = JSON.stringify({
        goal: "Research official docs and inspect project code safely",
        summary: "Two sequential review steps using persona-specific profiles.",
        nodes: [
          {
            nodeId: "research_docs",
            title: "Research official documentation",
            kind: "browse",
            role: "researcher",
            riskTier: "L0",
            idempotent: true,
            dependsOn: [],
            preconditions: ["goal_received"],
            postconditions: ["official_sources_identified"],
            instruction: "Summarize the official documentation relevant to the requested topic."
          },
          {
            nodeId: "inspect_code",
            title: "Inspect source-code structure",
            kind: "analyze",
            role: "engineer",
            riskTier: "L0",
            idempotent: true,
            dependsOn: ["research_docs"],
            preconditions: ["research_docs_completed"],
            postconditions: ["source_structure_summarized"],
            instruction: "Inspect the source-code structure without changing any file."
          }
        ]
      });
    } else if (allText.includes("You are MAYA for this mission step")) {
      answer = "MAYA research output: official documentation summary verified.";
    } else if (allText.includes("You are FRIDAY for this mission step")) {
      answer = "FRIDAY output: source-code structure inspected; no files changed.";
    } else {
      answer = "ULTRON central planning response.";
    }
    const response = {
      id: "mock-central-mission",
      object: "chat.completion",
      created: 1,
      model: body.model || "mock-central-model",
      choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }]
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
  });
  return { server, requests };
}

const mock = createMockModelServer();
await new Promise(resolve => mock.server.listen(0, "127.0.0.1", resolve));
const port = mock.server.address().port;
await saveProviderConfig({
  mode: "local",
  local: { apiBase: `http://127.0.0.1:${port}/v1`, model: "mock-central-single-brain" }
});

test("ULTRON plans one mission and switches persona capability packs sequentially on the same brain/model", async () => {
  await setExecutionMode("autonomous", { actor: "owner", reason: "isolated-central-mission-test" });
  const result = await executeTool("run_goal_workflow", {
    goal: "Research official docs then inspect project code",
    visibleBrowser: false,
    dryRun: false
  }, {
    actorRole: "agent:ULTRON",
    centralBrainMode: true,
    personaId: "ULTRON",
    missionId: "central-mission-test"
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, "completed");
  assert.ok(result.missionId);
  assert.equal(result.steps?.length, 2);
  assert.ok(result.steps.every(step => step.status === "completed"));
  assert.equal(mock.requests.length, 3, "one plan inference plus two sequential persona step inferences");
  assert.ok(mock.requests.every(req => req.model === "mock-central-single-brain"), "all stages must use the one configured Brain model");

  const plannerPrompt = mock.requests[0].messages.map(m => String(m.content || "")).join("\n");
  const mayaPrompt = mock.requests[1].messages.map(m => String(m.content || "")).join("\n");
  const fridayPrompt = mock.requests[2].messages.map(m => String(m.content || "")).join("\n");
  assert.match(plannerPrompt, /ULTRON CENTRAL MISSION PLANNER/);
  assert.ok(mayaPrompt.includes("You are MAYA for this mission step"));
  assert.ok(fridayPrompt.includes("You are FRIDAY for this mission step"));
  assert.ok(mayaPrompt.includes("You are MAYA for this mission step"));
  assert.ok(fridayPrompt.includes("You are FRIDAY for this mission step"));
  const traces = listTaskTraces({ missionId: "central-mission-test", limit: 20 });
  assert.ok(traces.some(trace => trace.agentId === "MAYA"), "research trace must be attributed to MAYA");
  assert.ok(traces.some(trace => trace.agentId === "FRIDAY"), "engineering trace must be attributed to FRIDAY");
  const activity = listPersonaActivity({ missionId: "central-mission-test", limit: 50 });
  assert.ok(activity.some(item => item.personaId === "MAYA" && item.activityType === "mission_step_completed"));
  assert.ok(activity.some(item => item.personaId === "FRIDAY" && item.activityType === "mission_step_completed"));
});

test("Central Brain resumes a queued persisted mission without replanning or changing the model", async () => {
  const missionId = "central-mission-resume-test";
  createMission({
    missionId,
    objective: "Resume the saved Central Brain workflow",
    normalizedIntent: "goal_workflow",
    taskType: "deep_research",
    workspace: "sample-project",
    riskTier: "L0",
    nodes: [
      {
        nodeId: "resume_research",
        title: "Research stored requirements",
        role: "researcher",
        kind: "browse",
        idempotent: true,
        instruction: "Summarize the stored requirements and cite official references."
      },
      {
        nodeId: "resume_review",
        title: "Review stored project design",
        role: "engineer",
        kind: "analyze",
        idempotent: true,
        dependsOn: ["resume_research"],
        instruction: "Review the stored project design without changing files."
      }
    ]
  });
  updateMissionStatus(missionId, "paused", { error: "Test checkpoint pause" });
  const before = mock.requests.length;
  const result = await executeTool("run_goal_workflow", {
    goal: "Resume the saved Central Brain workflow",
    workspace: "sample-project",
    resumeMissionId: missionId
  }, {
    actorRole: "agent:ULTRON",
    centralBrainMode: true,
    personaId: "ULTRON",
    missionId
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "completed");
  assert.equal(result.reused, true);
  assert.equal(result.workspace, "sample-project");
  assert.equal(mock.requests.length, before + 2, "resume uses two persona turns and must not run a fresh planner inference");
});

test.after(async () => {
  closeMemoryDb();
  await new Promise(resolve => mock.server.close(resolve));
  await fs.rm(tempData, { recursive: true, force: true });
});
