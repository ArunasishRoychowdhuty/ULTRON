import assert from "node:assert/strict";
import { getSystemGraphStatus, searchSystemGraph, readSystemGraphSvg } from "../ultron-core/ultron-knowledge/system-graph.mjs";
import { executeTool, toolDefinitions } from "../ultron-core/ultron-tools/tools.mjs";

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
const traceId = "system-graph-test-trace";
const missionId = "system-graph-test-mission";
const toolSearch = await executeTool(
  "system_graph_search",
  { query: "Control Center API", limit: 5 },
  { traceId, missionId }
);
assert.ok(Array.isArray(toolSearch), "agent tool should return search results");
assert.ok(toolSearch.execution?.traceId, "tool execution should expose a trace identifier");
const latestGraphStatus = await getSystemGraphStatus();
const latestOperation = latestGraphStatus.operationalState.recentOperations[0];
assert.equal(latestOperation.traceId, traceId);
assert.equal(latestOperation.missionId, missionId);
assert.equal(latestOperation.toolName, "system_graph_search");
assert.equal(latestOperation.status, "unverified");
assert.equal(latestOperation.verification.postconditionVerified, false);
assert.equal(typeof latestOperation.durationMs, "number");

const privateMarker = "SHOULD_NOT_APPEAR_IN_TRACE";
await assert.rejects(() => executeTool(
  "unknown_tool_for_trace_test",
  { secretLikeArgument: privateMarker },
  { traceId: "system-graph-error-trace" }
));
const failedTrace = (await getSystemGraphStatus()).operationalState.recentOperations[0];
assert.equal(failedTrace.traceId, "system-graph-error-trace");
assert.equal(failedTrace.status, "execution_failed");
assert.equal(failedTrace.errorCode, "operation_error");
assert.equal(failedTrace.error, undefined);
assert.equal(JSON.stringify(failedTrace).includes(privateMarker), false);

console.log("ULTRON system graph tests passed:", JSON.stringify(status.stats));
