import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-tool-search-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { toolDefinitions, executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const {
  CORE_TOOL_DEFINITIONS,
  TOOL_SEARCH_DEFINITION,
  searchAvailableTools,
  formatToolSearchIndex
} = await import("../Ultrons.Brain/orchestrator/core-tools.mjs");
const { getPrimaryAgentPolicy } = await import("../Ultrons.Brain/orchestrator/agent-registry.mjs");
const { buildAgentSystemPrompt } = await import("../Ultrons.Brain/orchestrator/agent-constitution.mjs");
const { buildAgentPersonaPrompt } = await import("../Ultrons.Brain/orchestrator/agent-identity.mjs");
const { runAssistantTurn } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { runCentralBrainTurn } = await import("../Ultrons.Brain/orchestrator/central-brain.mjs");

await ensureStore();

test("tool_search deduplicates overlapping tools, removes duplicate toolDefinitions, and enforces persona allowlists", async () => {
  const defNames = new Set(toolDefinitions.map(t => t.function.name));
  for (const removed of ["linux_focus", "linux_manage_window", "linux_metrics", "engineering_status"]) {
    assert.equal(defNames.has(removed), false, `Duplicate tool ${removed} must not remain in toolDefinitions`);
  }
  const legacyExec = await executeTool("engineering_status");
  assert.equal(typeof legacyExec, "object", "Legacy direct execution fallback remains intact");

  const svcRes = searchAvailableTools({
    query: "restart systemd service",
    candidates: toolDefinitions,
    limit: 5
  });
  const svcNames = svcRes.matched.map(m => m.name);
  assert.ok(svcNames.includes("privileged_service_control"), "Must surface canonical privileged_service_control");
  assert.ok(!svcNames.includes("privileged_service_restart"), "Must collapse redundant privileged_service_restart onto privileged_service_control");

  const mayaAllow = new Set(getPrimaryAgentPolicy("MAYA", { includeFastOsTools: false, centralBrainMode: true }).allowedTools);
  const mayaRes = searchAvailableTools({
    query: "shell bash git patch wifi battery",
    allowedSet: mayaAllow,
    candidates: toolDefinitions,
    limit: 6
  });
  for (const m of mayaRes.matched) {
    assert.ok(mayaAllow.has(m.name), `MAYA tool_search leaked forbidden tool ${m.name}`);
  }

  const bnRes = searchAvailableTools({
    query: "ওয়াইফাই নেটওয়ার্ক",
    candidates: toolDefinitions,
    limit: 4
  });
  assert.ok(bnRes.matched.some(m => m.name === "linux_dbus_native" || m.name === "linux_system_inspect"), "Bengali query must resolve native OS tools");
  assert.match(formatToolSearchIndex(mayaAllow, toolDefinitions), /tool_search\(query\)/);
  assert.ok(JSON.stringify(CORE_TOOL_DEFINITIONS).length < 9812, "CORE_TOOL_DEFINITIONS descriptions should stay slimmed");
  assert.ok(JSON.stringify(TOOL_SEARCH_DEFINITION).length < 600);
});

test("Interactive prompt sizes are deduplicated and dramatically smaller", () => {
  const ul = buildAgentSystemPrompt(buildAgentPersonaPrompt("ULTRON", { compact: false }), "", { personaId: "ULTRON" });
  const comp = buildAgentSystemPrompt(buildAgentPersonaPrompt("ULTRON", { compact: true }), "", { compact: true, personaId: "ULTRON" });
  assert.ok(ul.length < 4000, `Interactive non-compact prompt should be <4000 chars, got ${ul.length}`);
  assert.ok(comp.length < 1800, `Compact prompt should be <1800 chars, got ${comp.length}`);
});

test("Hybrid runAssistantTurn sends 0 tools on casual chat and dynamically hydrates tools via tool_search in cloud mode", async () => {
  const seenRequests = [];
  let actionStep = 0;
  const srv = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c.toString("utf8");
    const body = JSON.parse(raw || "{}");
    const lastUser = [...(body.messages || [])].reverse().find(m => m.role === "user")?.content || "";
    if (lastUser.includes("Classify user request")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify({ agent: "ULTRON", reason: "test" }) } }] }));
      return;
    }
    seenRequests.push(body);
    if (lastUser.includes("হ্যালো")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "হ্যালো! বলুন কীভাবে সাহায্য করব?" } }] }));
      return;
    }

    actionStep++;
    if (actionStep === 1) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "call-search-1",
              type: "function",
              function: { name: "tool_search", arguments: JSON.stringify({ query: "pc status ram", limit: 3 }) }
            }]
          }
        }]
      }));
      return;
    }
    if (actionStep === 2) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "call-pc-2",
              type: "function",
              function: { name: "get_pc_status", arguments: "{}" }
            }]
          }
        }]
      }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "PC status checked via hydrated tool." } }] }));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}/v1`;
    await saveProviderConfig({
      mode: "cloud",
      cloud: { apiBase: base, model: "mock-cloud-hybrid", apiKey: "mock" },
      local: { apiBase: "", model: "", apiKey: "" }
    });

    const casual = await runCentralBrainTurn({ text: "হ্যালো", personaId: "ULTRON" });
    assert.match(casual.answer, /হ্যালো/);
    assert.equal(seenRequests[0].tools, undefined, "Casual cloud chat must send 0 tools");

    const action = await runAssistantTurn({ text: "Run diagnostics on the host telemetry" });
    assert.equal(action.answer, "PC status checked via hydrated tool.");
    const round1Tools = (seenRequests[1].tools || []).map(t => t.function.name);
    const round2Tools = (seenRequests[2].tools || []).map(t => t.function.name);
    assert.ok(round1Tools.includes("tool_search"), "Round 1 must expose tool_search");
    assert.ok(round1Tools.length <= 5, `Round 1 should send <=5 tools instead of 105, got ${round1Tools.length}`);
    assert.ok(round2Tools.includes("get_pc_status"), "Round 2 must dynamically hydrate get_pc_status after tool_search");
    assert.ok(action.transcript.some(t => t.tool === "tool_search" && t.result?.loadedTools?.includes("get_pc_status")));
    assert.ok(action.transcript.some(t => t.tool === "get_pc_status" && t.result?.totalMemoryGB > 0));
  } finally {
    srv.close();
  }
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
