import assert from "node:assert/strict";
import { toolDefinitions, executeTool } from "../ultron-core/ultron-tools/tools.mjs";
import { getDesktopCompanionStatus } from "../ultron-core/ultron-desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../ultron-core/ultron-system/privileged-broker.mjs";
import { refreshSystemGraphIfChanged, searchSystemGraph } from "../ultron-core/ultron-knowledge/system-graph.mjs";
import { selectCompactToolsForPrompt, isWindowsAgentIntent } from "../ultron-core/ultron-orchestrator/agents.mjs";

const names = new Set(toolDefinitions.map(item => item.function?.name));
for (const name of ["system_graph_status", "desktop_companion_status", "desktop_companion_refresh", "privileged_broker_status", "windows_file_search"]) {
  assert.ok(names.has(name), "Missing tool definition: " + name);
}
const companion = getDesktopCompanionStatus();
assert.equal(companion.mode, "user-session-native-bridge");
assert.equal(companion.telemetrySource, "windows-builtin-apis-only");
assert.equal(companion.externalToolsUsed, false);
assert.equal(typeof companion.running, "boolean");
const broker = await getPrivilegedBrokerStatus();
assert.equal(typeof broker.connected, "boolean");
assert.equal(typeof broker.installed, "boolean");
const brokerTool = await executeTool("privileged_broker_status");
assert.equal(typeof brokerTool.connected, "boolean");

const drySearch = await executeTool("windows_file_search", { query: "package.json", scope: "ultron", dryRun: true });
assert.equal(drySearch.ok, true);
assert.equal(drySearch.dryRun, true);
assert.equal(drySearch.apiSource, "windows-builtin-wsearch-oledb");
assert.equal(drySearch.externalToolsUsed, false);

const liveSearch = await executeTool("windows_file_search", { query: "package.json", scope: "ultron", limit: 5 });
assert.equal(liveSearch.ok, true);
assert.equal(liveSearch.externalToolsUsed, false);
assert.ok(liveSearch.apiSource.startsWith("windows-builtin-"), "File search must use built-in Windows APIs only");
assert.ok(liveSearch.count >= 1 && liveSearch.files.some(f => String(f.name).toLowerCase() === "package.json"), "windows_file_search should locate package.json inside ULTRON");

const osEvents = await executeTool("windows_system_inspect", { category: "os_events" });
assert.equal(osEvents.category, "os_events");
assert.equal(osEvents.apiSource, "windows-builtin-cim-eventlog");
assert.equal(osEvents.externalToolsUsed, false);

const searchIndex = await executeTool("windows_system_inspect", { category: "search_index" });
assert.equal(searchIndex.category, "search_index");
assert.equal(searchIndex.apiSource, "windows-builtin-wsearch-oledb");
assert.equal(searchIndex.externalToolsUsed, false);

const overlayPrompt = '[Active Target OS Window: hwnd=4242, pid=111, title="Notepad"]\nRead the text';
assert.equal(isWindowsAgentIntent(overlayPrompt), true);
const overlayToolNames = selectCompactToolsForPrompt(overlayPrompt).map(t => t.function.name);
assert.ok(overlayToolNames.includes("windows_uia_tree") && overlayToolNames.includes("windows_uia_read_text"));

await refreshSystemGraphIfChanged({ force: true });
const graphHits = await searchSystemGraph("privileged broker companion", { limit: 8 });
assert.ok(Array.isArray(graphHits), "System Brain Graph search should return an array.");
assert.ok(graphHits.some(hit => (hit.files || []).some(file => file.includes("privileged-broker") || file.includes("companion"))), "Bridge modules should be discoverable from System Brain Graph.");
console.log("ULTRON bridge integration tests passed:", JSON.stringify({
  companionMode: companion.mode,
  telemetrySource: companion.telemetrySource,
  brokerConnected: broker.connected,
  fileSearchSource: liveSearch.apiSource,
  fileSearchCount: liveSearch.count,
  wsearchStatus: searchIndex.serviceStatus,
  graphStats: graphHits.stats || null
}));
