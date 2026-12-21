import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-sys-graph-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { issueApprovalToken } = await import("../Ultrons.Memory/store/mode-policy.mjs");
const { getSystemGraphStatus, searchSystemGraph, readSystemGraphSvg, refreshSystemGraphIfChanged } = await import("../Ultrons.Brain/knowledge/system-graph.mjs");
const { executeTool, toolDefinitions } = await import("../Ultrons.Execution/tools/tools.mjs");

await ensureStore();

try {
await refreshSystemGraphIfChanged({ force: true });
const status = await getSystemGraphStatus();
assert.equal(status.ok, true);
assert.ok(status.stats.fileCount >= 1, "graph should index project source files");
assert.ok(status.stats.groupCount >= 1, "graph should contain subsystem notes");
assert.ok(status.stats.importCount >= 1, "graph should contain dependency links");

const vision = await searchSystemGraph("AT-SPI2 desktop screenshot", { limit: 8 });
assert.ok(vision.some(x => x.title === "Ultrons.Execution/desktop"), "vision query should find desktop subsystem");
assert.ok(vision.some(x => x.title === "Ultrons.Execution/engines/linux-native"), "vision query should find native Linux engine");

const linuxSubsys = await searchSystemGraph("Linux AT-SPI2 PipeWire V4L2 system", { limit: 10 });
assert.ok(linuxSubsys.some(x => x.title === "Ultrons.Execution/system" || x.title === "Ultrons.Execution/engines/linux-native"), "Linux query should find native/system subsystem");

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
const unknownArgs = { secretLikeArgument: privateMarker };
const { token: traceToken } = issueApprovalToken({
  tool: "unknown_tool_for_trace_test",
  args: unknownArgs,
  operationId: "system-graph-error-trace",
  ownerIdentity: "owner"
});
await assert.rejects(() => executeTool(
  "unknown_tool_for_trace_test",
  unknownArgs,
  { traceId: "system-graph-error-trace", operationId: "system-graph-error-trace", approvalToken: traceToken }
));
const failedTrace = (await getSystemGraphStatus()).operationalState.recentOperations[0];
assert.equal(failedTrace.traceId, "system-graph-error-trace");
assert.equal(failedTrace.status, "execution_failed");
assert.equal(failedTrace.errorCode, "operation_error");
assert.equal(failedTrace.error, undefined);
assert.equal(JSON.stringify(failedTrace).includes(privateMarker), false);

console.log("ULTRON system graph tests passed:", JSON.stringify(status.stats));
} finally {
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}
