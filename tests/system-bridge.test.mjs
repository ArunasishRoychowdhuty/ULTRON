import assert from "node:assert/strict";
import { toolDefinitions, executeTool } from "../core/tools/tools.mjs";
import { getDesktopCompanionStatus } from "../core/desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../core/system/privileged-broker.mjs";
import { refreshSystemGraphIfChanged, searchSystemGraph } from "../core/knowledge/system-graph.mjs";

const names = new Set(toolDefinitions.map(item => item.function?.name));
for (const name of ["system_graph_status", "desktop_companion_status", "desktop_companion_refresh", "privileged_broker_status"]) {
  assert.ok(names.has(name), "Missing tool definition: " + name);
}
const companion = getDesktopCompanionStatus();
assert.equal(companion.mode, "user-session-native-bridge");
assert.equal(typeof companion.running, "boolean");
const broker = await getPrivilegedBrokerStatus();
assert.equal(typeof broker.connected, "boolean");
assert.equal(typeof broker.installed, "boolean");
const brokerTool = await executeTool("privileged_broker_status");
assert.equal(typeof brokerTool.connected, "boolean");
await refreshSystemGraphIfChanged({ force: true });
const graphHits = await searchSystemGraph("privileged broker companion", { limit: 8 });
assert.ok(Array.isArray(graphHits), "System Brain Graph search should return an array.");
assert.ok(graphHits.some(hit => (hit.files || []).some(file => file.includes("privileged-broker") || file.includes("companion"))), "Bridge modules should be discoverable from System Brain Graph.");
console.log("ULTRON bridge integration tests passed:", JSON.stringify({
  companionMode: companion.mode,
  brokerConnected: broker.connected,
  graphStats: graphHits.stats || null
}));
