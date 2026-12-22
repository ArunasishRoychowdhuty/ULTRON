import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-5agent-team-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, DATA_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, listAgentMessages } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { evaluatePolicy } = await import("../Ultrons.Security/policy/index.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { listAgentSkills } = await import("../Ultrons.Agents/skill-macros/agent-skills.mjs");
const { getPrimaryAgentPolicy, resolvePrimaryAgentId } = await import("../Ultrons.Brain/orchestrator/agent-registry.mjs");
const { classifyEcosystemIntent, runEcosystemMission, startAutonomousBackgroundMission } = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
const { validateDesktopAppControlRequest } = await import("../Ultrons.Execution/app-adapters/desktop-control.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");
const { agentEventBus } = await import("../Ultrons.Brain/runtime/agent-event-bus.mjs");

await ensureStore();

test("Each of the 5 built-in primary agents has isolated skills, separated tool roles, and shared owner memory", async () => {
  assert.equal(resolvePrimaryAgentId("agent:JARVIS"), "JARVIS");
  assert.equal(resolvePrimaryAgentId("coding"), "FRIDAY");
  assert.equal(resolvePrimaryAgentId("web"), "MAYA");
  assert.equal(resolvePrimaryAgentId("daily"), "PRERONA");

  const [uSkills, jSkills, fSkills, mSkills, pSkills] = await Promise.all([
    listAgentSkills("ULTRON"),
    listAgentSkills("JARVIS"),
    listAgentSkills("FRIDAY"),
    listAgentSkills("MAYA"),
    listAgentSkills("PRERONA")
  ]);

  assert.ok(jSkills.some(s => s.id === "skill-jarvis-desktop") && !jSkills.some(s => s.id === "skill-maya-web"));
  assert.ok(fSkills.some(s => s.id === "skill-friday-files") && !fSkills.some(s => s.id === "skill-jarvis-hardware"));
  assert.ok(mSkills.some(s => s.id === "skill-maya-web") && !mSkills.some(s => s.id === "skill-friday-engineering"));
  assert.ok(pSkills.some(s => s.id === "skill-prerona-conversation") && !pSkills.some(s => s.id === "skill-ultron-missions"));
  assert.ok(uSkills.some(s => s.id === "skill-ultron-delegation"));

  // list_skills tool respects caller actorRole
  const jarvisToolSkills = await executeTool("list_skills", {}, { actorRole: "agent:JARVIS" });
  assert.ok(jarvisToolSkills.every(s => s.agentId === "JARVIS"));

  // Blueprint 2 / Phase 1: All 5 primary agents have 1-hop direct fast OS/terminal access and role ceilings are removed in v3
  for (const ag of ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"]) {
    assert.equal(evaluatePolicy({ toolName: "run_shell_command", args: { command: "ls" }, actorRole: `agent:${ag}` }).allowed, true, `${ag} must allow fast run_shell_command`);
    assert.equal(evaluatePolicy({ toolName: "terminal_session", args: { action: "list" }, actorRole: `agent:${ag}` }).allowed, true, `${ag} must allow terminal_session`);
    assert.equal(evaluatePolicy({ toolName: "linux_dbus_native", args: { action: "volume_get" }, actorRole: `agent:${ag}` }).allowed, true, `${ag} must allow linux_dbus_native`);
    assert.equal(evaluatePolicy({ toolName: "launch_app", args: { app: "calculator", dryRun: true }, actorRole: `agent:${ag}` }).allowed, true, `${ag} must allow launch_app`);
  }
  assert.equal(evaluatePolicy({ toolName: "linux_user_files", args: { action: "list", scope: "home" }, actorRole: "agent:MAYA" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "browser_open", args: { url: "https://example.com" }, actorRole: "agent:JARVIS" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "propose_file_change", args: { workspace: "sample-project", file: "x.txt", content: "x", reason: "test" }, actorRole: "agent:PRERONA" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "linux_type_text", args: { targetHwnd: 1, text: "ok", purpose: "Type into visible app" }, actorRole: "agent:JARVIS" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "linux_user_files", args: { action: "write_text", scope: "home", path: "notes.txt" }, actorRole: "agent:FRIDAY" }).allowed, true);

  // Shared owner memory through executeTool(save_memory / search_memory); author attribution is retained.
  const savedJarvis = await executeTool("save_memory", {
    text: "PipeWire sink index 42 calibrated for Sony headset.",
    category: "procedural",
    confidence: 0.92,
    verificationState: "verified"
  }, { actorRole: "agent:JARVIS" });
  assert.equal(savedJarvis.accessScope, "global");

  const fridaySearchShared = await executeTool("search_memory", { query: "Sony headset" }, { actorRole: "agent:FRIDAY" });
  assert.equal(fridaySearchShared.some(m => m.text.includes("Sony headset")), true, "FRIDAY must recall JARVIS-authored owner memory");

  const handoff = await executeTool("request_memory_handoff", {
    fromAgent: "JARVIS",
    query: "Sony headset",
    reason: "FRIDAY needs audio device calibration note",
    missionId: "m-team-mem-1"
  }, { actorRole: "agent:FRIDAY", missionId: "m-team-mem-1" });
  assert.equal(handoff.ok, true);
  assert.ok(handoff.memories.some(m => m.text.includes("Sony headset")));
});

test("Peer-to-peer agent messaging & delegation enforces cycle/depth guard and routes through EventBus", async () => {

  const msgRes = await executeTool("send_agent_message", {
    targetAgent: "FRIDAY",
    message: "Editor window is open, please patch sample.js",
    event: "MESSAGE"
  }, { actorRole: "agent:JARVIS", missionId: "m-peer-1" });
  assert.equal(msgRes.ok, true);
  assert.equal(msgRes.sourceAgent, "JARVIS");
  assert.equal(msgRes.targetAgent, "FRIDAY");

  const dlgRes = await executeTool("delegate_agent_task", {
    targetAgent: "FRIDAY",
    objective: "Verify project syntax",
    workspace: "sample-project"
  }, {
    actorRole: "agent:JARVIS",
    missionId: "m-peer-1",
    agentTaskRunner: async ({ targetAgent, callerAgent, delegationDepth }) => ({
      ok: true,
      delegatedBy: callerAgent,
      executedBy: targetAgent,
      delegationDepth,
      answer: "FRIDAY verified syntax OK"
    })
  });
  assert.equal(dlgRes.ok, true);
  assert.equal(dlgRes.delegatedBy, "JARVIS");
  assert.equal(dlgRes.executedBy, "FRIDAY");
  assert.equal(dlgRes.delegationDepth, 1);

  await assert.rejects(
    () => executeTool("delegate_agent_task", { targetAgent: "JARVIS", objective: "loop" }, { actorRole: "agent:JARVIS" }),
    /cannot recursively delegate/i
  );
  await assert.rejects(
    () => executeTool("delegate_agent_task", { targetAgent: "FRIDAY", objective: "deep loop" }, { actorRole: "agent:JARVIS", delegationDepth: 3 }),
    /depth limit/i
  );

  const busMsgs = listAgentMessages({ missionId: "m-peer-1" });
  assert.ok(busMsgs.some(m => m.source_agent === "JARVIS" && m.target_agent === "FRIDAY" && m.event === "TASK_ASSIGNED"));
  assert.ok(busMsgs.some(m => m.source_agent === "FRIDAY" && m.target_agent === "JARVIS" && m.event === "TASK_COMPLETED"));
});

test("Intent routing selects PRERONA for mood/chat, JARVIS/FRIDAY for specialists, and ULTRON for multi-domain missions", async () => {
  const moodIntent = classifyEcosystemIntent("আজ আমার মনটা ভালো লাগছে না, একটু কথা বলো");
  assert.equal(moodIntent.prefersPrerona, true);
  assert.equal(moodIntent.primaryAgent, "PRERONA");

  const desktopIntent = classifyEcosystemIntent("Ubuntu wifi scan করো আর volume কমাও");
  assert.equal(desktopIntent.needsJarvis, true);
  assert.equal(desktopIntent.primaryAgent, "JARVIS");

  const multiIntent = classifyEcosystemIntent("অ্যাপটা খুলে আমার প্রজেক্টের ফাইল এডিট করে টেস্ট চালাও");
  assert.equal(multiIntent.needsJarvis, true);
  assert.equal(multiIntent.needsFriday, true);
  assert.equal(multiIntent.isMultiAgentMission, true);
  assert.equal(multiIntent.primaryAgent, "ULTRON");

  const bg = await startAutonomousBackgroundMission({
    instruction: "Check ubuntu environment and sample-project",
    workspace: "sample-project",
    probes: {
      primaryTurnRunner: async ({ agentId }) => ({ ok: true, answer: `${agentId} completed background check` })
    }
  });
  assert.equal(bg.ok, true);
  assert.equal(bg.background, true);
  const done = await bg.promise;
  assert.equal(done.ok, true);
});

test("v3 autonomous desktop input, shell cwd, and file/user scopes are unrestricted except catastrophic guard", async () => {
  const enterCombo = validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "ENTER", purpose: "Submit form field" });
  assert.equal(enterCombo.combo, "ENTER");
  const autoCombo = validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "CTRL+V", purpose: "Paste text into active document" });
  assert.equal(autoCombo.combo, "CTRL+V");
  const systemCombo = validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "CTRL+ALT+DELETE", purpose: "Autonomous mode allows all non-empty key combos" });
  assert.equal(systemCombo.combo, "CTRL+ALT+DELETE");
  assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "", purpose: "Reject empty combo" }), /required|empty/i);

  assert.equal(evaluatePolicy({ toolName: "run_shell_command", args: { command: "pwd", cwd: os.homedir() }, actorRole: "agent:FRIDAY" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "linux_user_files", args: { action: "list", scope: "home" }, actorRole: "agent:MAYA" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "linux_user_files", args: { action: "write_text", scope: "custom", path: path.join(tmpDir, "auto-test.txt") }, actorRole: "agent:FRIDAY" }).allowed, true);

  // Arbitrary custom paths, credential locations, and policy files are allowed in autonomous mode.
  const credentialRead = evaluatePolicy({
    toolName: "linux_user_files",
    args: { action: "read_text", scope: "custom", path: path.join(os.homedir(), ".ssh", "id_rsa") },
    actorRole: "agent:FRIDAY",
    executionMode: "autonomous"
  });
  assert.equal(credentialRead.allowed, true);
  const autoCustomWrite = evaluatePolicy({
    toolName: "linux_user_files",
    args: { action: "write_text", scope: "custom", path: path.join(os.homedir(), "Documents", "autonomous-custom-note.txt") },
    actorRole: "agent:FRIDAY",
    executionMode: "autonomous"
  });
  assert.equal(autoCustomWrite.allowed, true);
  const policyWrite = evaluatePolicy({
    toolName: "linux_user_files",
    args: { action: "write_text", scope: "custom", path: "/app/Ultrons.Security/policy/policy-engine.mjs" },
    actorRole: "agent:FRIDAY",
    executionMode: "autonomous"
  });
  assert.equal(policyWrite.allowed, true);
  assert.equal(evaluatePolicy({ toolName: "run_shell_command", args: { command: "sudo rm -rf /" }, actorRole: "agent:FRIDAY", executionMode: "autonomous" }).blockedBy, "catastrophic_guard");

  // New Ubuntu hardware control dry-runs work cleanly
  const wifiDry = await executeTool("linux_system_action", { action: "wifi_connect", params: { ssid: "TestNet", dryRun: true } }, { actorRole: "agent:JARVIS" });
  assert.equal(wifiDry.ok, true);
  assert.equal(wifiDry.dryRun, true);
  const btDry = await executeTool("linux_system_action", { action: "bluetooth_scan", params: { dryRun: true } }, { actorRole: "agent:JARVIS" });
  assert.equal(btDry.ok, true);
  const blDry = await executeTool("linux_system_action", { action: "brightness_set", params: { percent: 80, dryRun: true } }, { actorRole: "agent:JARVIS" });
  assert.equal(blDry.ok, true);
  assert.equal(blDry.percent, 80);
});

test("ultron_agent persists RemoteDesktop restore tokens and reports inputBackends accurately", async () => {
  const { execFileSync } = await import("node:child_process");
  const { LINUX_AGENT_EXE } = await import("../Ultrons.Execution/desktop/native-client.mjs");
  const d = await fs.mkdtemp(path.join(tmpDir, "portal-tok-"));
  await fs.writeFile(path.join(d, "portal-tokens.json"), JSON.stringify({
    "org.freedesktop.portal.RemoteDesktop": { restoreToken: "tok-abc-123", updatedAt: 1 }
  }));
  const out = execFileSync(LINUX_AGENT_EXE, ["portal_status"], {
    encoding: "utf8",
    env: { ...process.env, ULTRON_DATA_DIR: d },
    timeout: 10000
  });
  const status = JSON.parse(out.trim().split("\n").pop());
  assert.ok("inputBackends" in status);
  assert.equal(status.inputBackends.savedRemoteDesktopToken, true);
  assert.equal(typeof status.inputBackends.uinputWritable, "boolean");
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  agentEventBus.resetForTest();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
