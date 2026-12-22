import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-maya-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { validateUrl, findBrowserExecutable, browser_open, browser_snapshot, browser_close } = await import("../Ultrons.Execution/tools/browser-automation.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");

await ensureStore();

test("Browser URL normalization accepts any valid URL scheme and rejects empty or malformed input", () => {
  assert.equal(validateUrl("https://example.com/docs"), "https://example.com/docs");
  assert.equal(validateUrl("file:///etc/passwd"), "file:///etc/passwd");
  assert.equal(validateUrl("javascript:alert(1)"), "javascript:alert(1)");
  assert.equal(validateUrl("data:text/html,<h1>x</h1>"), "data:text/html,<h1>x</h1>");
  assert.equal(validateUrl("ftp://example.com/file.txt"), "ftp://example.com/file.txt");
  assert.equal(validateUrl("", { allowBlank: true }), "about:blank");
  assert.throws(() => validateUrl(""), /non-empty string/i);
  assert.throws(() => validateUrl("not a url"), /Invalid URL/i);
});

test("MAYA unavailable dependency state is reported honestly without blocking sibling agents", async () => {
  agentRuntimeManager.resetForTest();
  await agentRuntimeManager.initAgentMemoryConnections();
  agentRuntimeManager.startAgentEventListeners();

  const maya = await agentRuntimeManager.initializeAgent("MAYA", {
    probes: { checkBrowser: async () => ({ ok: false, error: "CDP binary missing", checks: { cdpSupported: false } }) }
  });
  const friday = await agentRuntimeManager.initializeAgent("FRIDAY");
  assert.equal(maya.healthStatus, "unavailable");
  assert.equal(maya.runtimeState, "unavailable");
  assert.match(maya.lastError, /CDP binary missing/i);
  assert.equal(friday.runtimeState, "ready");
});

test("MAYA CDP session extracts live local HTTP test page content when browser binary exists", async () => {
  const exe = findBrowserExecutable();
  if (!exe) return;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><head><title>MAYA Sandbox Page</title></head><body><h1>Verified Content</h1><a href='/next'>Docs</a></body></html>");
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    await browser_open({ url: `http://127.0.0.1:${port}/`, headless: true, timeoutMs: 12000 });
    const snap = await browser_snapshot();
    assert.equal(snap.ok, true);
    assert.match(snap.title || "", /MAYA Sandbox Page/);
    assert.match(snap.text || "", /Verified Content/);
  } finally {
    await browser_close();
    server.close();
  }
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
