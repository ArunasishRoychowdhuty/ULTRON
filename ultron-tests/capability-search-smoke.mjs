import { ensureStore } from "../ultron-core/ultron-memory/store.mjs";
await ensureStore();
const { executeTool } = await import("../ultron-core/ultron-tools/tools.mjs");
const result = await executeTool("escalate_capability_gap", {
  topic: "Recovery web-search integration test",
  question: "Find reliable implementation guidance for an application error and show source references.",
  context: "Synthetic test only. No private files, credentials, or user data.",
  openInEditor: false,
  openChatGptInBrowser: false
});
console.log(JSON.stringify({
  ok: result.ok,
  consulted: result.consulted,
  packetCreated: Boolean(result.packetPath),
  searchOk: result.webResearch?.ok,
  searchProvider: result.webResearch?.provider,
  searchResults: result.webResearch?.results?.length || 0,
  editorUsed: result.editorUsed,
  browserOpened: result.openedChatGptInBrowser,
  message: result.message
}, null, 2));
if (!result.ok || !result.packetPath || !result.webResearch) process.exitCode = 1;
