import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-e2e-data-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { readJson, writeJson } = await import("../Ultrons.Memory/store/store.mjs");

const PKG = JSON.parse(await fs.readFile(path.join(process.cwd(), "package.json"), "utf8"));
const testFile = "ULTRON-APPROVAL-TEST.md";
const absoluteFile = path.join(process.cwd(), "Ultrons.Runtime", "workspaces", "projects", "sample-project", testFile);

function startEphemeralServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), "Ultrons.Interface", "control-center", "server", "server.mjs")], {
      cwd: process.cwd(),
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDataDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Timed out starting ephemeral ULTRON server: " + err));
    }, 10000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: "http://127.0.0.1:" + m[1] });
      }
    });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("exit", code => {
      clearTimeout(timer);
      reject(new Error("Ephemeral server exited early (" + code + "): " + err));
    });
  });
}

const { child, baseUrl } = await startEphemeralServer();
const localToken = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();
try {
  // 1. Health version & unified engine status check
  const health = await fetch(baseUrl + "/api/health").then(r => r.json());
  assert.equal(health.version, PKG.version, "Health version should match package.json");

  const engineStatus = await fetch(baseUrl + "/api/engine/status").then(r => r.json());
  assert.equal(engineStatus.ok, true);
  if (engineStatus.nativeLinuxEngine) {
    assert.equal(engineStatus.nativeLinuxEngine.ok, true, "Linux native engine must report ok");
  } else {
    assert.equal(engineStatus.nativeLinuxEngine.ok, true, "Native Linux engine metrics must report ok");
  }
  assert.equal(engineStatus.antigravitySdk.ok, true, "Google Antigravity SDK doctor must succeed");
  assert.equal(engineStatus.git.available, true, "Git must be installed and reachable");
  assert.ok(engineStatus.localLlm && engineStatus.localLlm.ramProfile, "/api/engine/status must include localLlm");

  const probeResp = await fetch(baseUrl + "/api/providers/probe").then(r => r.json());
  assert.equal(probeResp.ok, true, "/api/providers/probe must succeed");
  assert.ok(probeResp.ramProfile && probeResp.status && probeResp.readiness, "/api/providers/probe must return ramProfile, status, and readiness");
  assert.equal(probeResp.hybridEngine?.activeInDefaultChat, true, "Hybrid engine must report active in default /api/chat");
  assert.equal(probeResp.hybridEngine?.experimental, false);
  assert.ok(engineStatus.runtimeHealth?.resourceHealth && engineStatus.runtimeHealth?.operationalReadiness, "/api/engine/status runtimeHealth must separate resourceHealth and operationalReadiness");

  const winListResp = await fetch(baseUrl + "/api/computer/windows").then(r => r.json());
  assert.equal(winListResp.ok, true, "/api/computer/windows must succeed");
  assert.equal(typeof winListResp.browserOpen, "boolean", "/api/computer/windows must report browserOpen");

  // 2. CSRF & Content-Type guard checks
  const badOrigin = await fetch(baseUrl + "/api/computer/launch", {
    method: "POST",
    headers: { "content-type": "application/json", "origin": "https://evil.example" },
    body: JSON.stringify({ app: "editor" })
  });
  assert.equal(badOrigin.status, 403, "Cross-origin POST must be rejected with 403");

  const badType = await fetch(baseUrl + "/api/computer/launch", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ app: "editor" })
  });
  assert.equal(badType.status, 415, "Non-JSON Content-Type POST must be rejected with 415");

  const missingToken = await fetch(baseUrl + "/api/computer/launch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ app: "editor" })
  });
  assert.equal(missingToken.status, 401, "Missing X-Ultron-Token POST must be rejected with 401");

  // 3. Staged proposal -> full diff -> owner approval -> file applied -> rollback
  await fs.writeFile(absoluteFile, "# Original file before proposal\n", "utf8");
  const longBody = "# Owner approval test\nThis content should appear only after approval.\n" + "Line padding for diff check.\n".repeat(60);
  const idResult = await executeTool("propose_file_change", {
    workspace: "sample-project",
    file: testFile,
    content: longBody,
    reason: "Temporary verification of the staged-change approval and rollback workflow."
  });
  assert.ok(idResult.staged && idResult.requiresOwnerApproval);
  const proposalId = idResult.id;

  const state = await fetch(baseUrl + "/api/state").then(r => r.json());
  const pending = state.changes.find(x => x.id === proposalId);
  assert.ok(pending, "Proposal should remain pending.");
  assert.ok(pending.diff && pending.diff.length > 1200, "Full diff should not be truncated at 1200 characters.");
  assert.ok(pending.added >= 62, "Diff line addition count should be computed.");

  const approveResp = await fetch(baseUrl + "/api/changes/" + proposalId + "/approve", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: "{}"
  });
  assert.equal(approveResp.status, 200, "Owner approval route should apply the proposal.");
  assert.equal(await fs.readFile(absoluteFile, "utf8"), longBody);

  // Concurrent or repeat approve must be rejected (409 or 404)
  const repeatApprove = await fetch(baseUrl + "/api/changes/" + proposalId + "/approve", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: "{}"
  });
  assert.equal(repeatApprove.status, 404, "Already-approved change must not be approved twice.");

  const concurrentId = (await executeTool("propose_file_change", {
    workspace: "sample-project",
    file: testFile,
    content: longBody + "\n# Second proposal\n",
    reason: "Concurrent approve conflict check."
  })).id;
  const [c1, c2] = await Promise.all([
    fetch(baseUrl + "/api/changes/" + concurrentId + "/approve", { method: "POST", headers: { "content-type": "application/json", "x-ultron-token": localToken }, body: "{}" }),
    fetch(baseUrl + "/api/changes/" + concurrentId + "/approve", { method: "POST", headers: { "content-type": "application/json", "x-ultron-token": localToken }, body: "{}" })
  ]);
  const statuses = [c1.status, c2.status].sort();
  assert.deepEqual(statuses, [200, 409], "Concurrent approve on same change ID must succeed once and reject the second with 409.");
  await fetch(baseUrl + "/api/changes/" + concurrentId + "/rollback", { method: "POST", headers: { "content-type": "application/json", "x-ultron-token": localToken }, body: "{}" });

  const rollbackResp = await fetch(baseUrl + "/api/changes/" + proposalId + "/rollback", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: "{}"
  });
  assert.equal(rollbackResp.status, 200, "Rollback route should restore pre-approval file.");
  assert.equal(await fs.readFile(absoluteFile, "utf8"), "# Original file before proposal\n");

  // 4. Server-side chat persistence + Kill-Switch test
  const memAdd = await fetch(baseUrl + "/api/memory", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ text: "FTS5 persistence check token", category: "semantic" })
  });
  assert.equal(memAdd.status, 201);
  const fts = await fetch(baseUrl + "/api/memory/search?q=persistence").then(r => r.json());
  assert.ok(fts.items.some(x => x.text.includes("FTS5 persistence check")), "FTS5 endpoint should find memory");

  const ksOn = await fetch(baseUrl + "/api/safety/kill-switch", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ active: true })
  });
  assert.equal(ksOn.status, 200);
  const blockedChat = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ text: "hello" })
  });
  assert.equal(blockedChat.status, 423, "Kill-switch must halt /api/chat");

  const blockedWindow = await fetch(baseUrl + "/api/computer/window", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ action: "focus", title: "Notepad" })
  });
  assert.equal(blockedWindow.status, 423, "Kill-switch must halt /api/computer/window");

  const blockedBrowser = await fetch(baseUrl + "/api/computer/browser", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ action: "open", args: { url: "https://example.com" } })
  });
  assert.equal(blockedBrowser.status, 423, "Kill-switch must halt /api/computer/browser");

  const blockedLaunch = await fetch(baseUrl + "/api/computer/launch", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ app: "notepad" })
  });
  assert.equal(blockedLaunch.status, 423, "Kill-switch must halt /api/computer/launch");

  const blockedTask = await fetch(baseUrl + "/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ objective: "Inspect sample-project files carefully", workspace: "sample-project" })
  });
  assert.equal(blockedTask.status, 423, "Kill-switch must halt /api/tasks");

  await assert.rejects(
    () => executeTool("launch_app", { app: "notepad" }),
    /kill-switch/i,
    "Kill-switch must block launch_app tool"
  );
  await assert.rejects(
    () => executeTool("open_url", { url: "https://example.com" }),
    /kill-switch/i,
    "Kill-switch must block open_url tool"
  );

  await assert.rejects(
    () => executeTool("browser_open", { url: "https://example.com" }),
    /kill-switch/i,
    "Kill-switch must block browser_open tool"
  );
  await assert.rejects(
    () => executeTool("browser_navigate", { url: "https://example.com" }),
    /kill-switch/i,
    "Kill-switch must block browser_navigate tool"
  );
  await assert.rejects(
    () => executeTool("browser_eval", { expression: "1+1" }),
    /kill-switch/i,
    "Kill-switch must block browser_eval tool"
  );

  await fetch(baseUrl + "/api/safety/kill-switch", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ active: false })
  });

  // Trigger Tier 0 zero-LLM macro directly via /api/chat even when no LLM is configured
  await executeTool("compile_skill_macro", {
    name: "Chat Macro Smoke",
    triggers: ["run zero llm macro smoke"],
    steps: [{ tool: "get_pc_status", args: {} }]
  });
  const macroChat = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ text: "run zero llm macro smoke" })
  }).then(r => r.json());
  assert.equal(macroChat.tierUsed, "tier0_zero_llm_macro", "/api/chat must execute Tier 0 macro first");
  assert.equal(macroChat.llmCalls, 0);

  // Trigger a chat turn (expected 500 when no model configured, still persists error turn to server storage!)
  await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ text: "hello persistence" })
  });
  const chatHist = await fetch(baseUrl + "/api/chat/history").then(r => r.json());
  assert.ok(chatHist.items.some(m => m.role === "user" && m.content === "hello persistence"), "Server must persist user message");
  await fetch(baseUrl + "/api/chat/history", { method: "DELETE", headers: { "x-ultron-token": localToken } });
  const clearedHist = await fetch(baseUrl + "/api/chat/history").then(r => r.json());
  assert.equal(clearedHist.items.length, 0);

  // 5. Audit chain verification
  const audit = await fetch(baseUrl + "/api/audit/verify").then(r => r.json());
  assert.equal(audit.valid, true);

  console.log("PASS: health, engine/status, CSRF/Content-Type guards, full diff, approval+rollback, FTS5, kill-switch, server chat persistence, and audit chain.");
} finally {
  child.kill();
  await fs.rm(absoluteFile, { force: true });
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}
