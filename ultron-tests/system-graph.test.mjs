import assert from "node:assert/strict";
import { getSystemGraphStatus, searchSystemGraph, readSystemGraphSvg } from "../ultron-core/ultron-knowledge/system-graph.mjs";
import { executeTool, toolDefinitions } from "../ultron-core/ultron-tools/tools.mjs";
import { updateSystemGraphOperationalState } from "../ultron-core/ultron-knowledge/system-graph.mjs";

const status = await getSystemGraphStatus();
assert.equal(status.ok, true);
assert.ok(status.stats.fileCount >= 1, "graph should index project source files");
assert.ok(status.stats.groupCount >= 1, "graph should contain subsystem notes");
assert.ok(status.stats.importCount >= 1, "graph should contain dependency links");

const vision = await searchSystemGraph("Mirage desktop screenshot", { limit: 8 });
assert.ok(vision.some(x => x.title === "ultron-core/ultron-desktop"), "vision query should find desktop subsystem");
assert.ok(vision.some(x => x.title === "ultron-engines/ultron-vision"), "vision query should find vision engine");

const windows = await searchSystemGraph("Windows UIA native window manager", { limit: 10 });
assert.ok(windows.some(x => x.title === "ultron-core/ultron-system" || x.title === "ultron-engines/ultron-windows-native"), "Windows query should find native/system subsystem");

const svg = await readSystemGraphSvg();
assert.ok(svg.startsWith("<svg "), "architecture graph should render as SVG");
assert.ok(svg.includes("ULTRON BRAIN"), "SVG should identify the ULTRON brain");

for (const name of ["system_graph_status", "system_graph_search", "system_graph_rebuild"]) {
  assert.ok(toolDefinitions.some(x => x.function?.name === name), name + " should be registered");
}
const toolSearch = await executeTool("system_graph_search", { query: "Control Center API", limit: 5 });
assert.ok(Array.isArray(toolSearch), "agent tool should return search results");
assert.ok(toolSearch.execution?.traceId, "tool execution should expose a trace identifier");
const autoTraceState = await getSystemGraphStatus();
assert.equal(autoTraceState.operationalState.recentOperations[0].traceId, toolSearch.execution.traceId);
assert.equal(autoTraceState.operationalState.recentOperations[0].toolName, "system_graph_search");
assert.equal(autoTraceState.operationalState.recentOperations[0].status, "unverified");
const traceId = "system-graph-test-trace";
await updateSystemGraphOperationalState({
  operation: {
    operationId: "system-graph-test-operation",
    traceId,
    missionId: "system-graph-test-mission",
    toolName: "fixture_tool",
    action: "fixture_tool",
    status: "verified",
    idempotency: "idempotent",
    verification: { status: "verified", postconditionVerified: true },
    startedAt: "2026-12-05T00:00:00.000Z",
    finishedAt: "2026-12-05T00:00:00.010Z",
    durationMs: 10
  }
});
const latestGraphStatus = await getSystemGraphStatus();
const latestOperation = latestGraphStatus.operationalState.recentOperations[0];
assert.equal(latestOperation.traceId, traceId);
assert.equal(latestOperation.missionId, "system-graph-test-mission");
assert.equal(latestOperation.toolName, "fixture_tool");
assert.equal(latestOperation.durationMs, 10);
assert.equal(latestOperation.verification.postconditionVerified, true);

console.log("ULTRON system graph tests passed:", JSON.stringify(status.stats));
