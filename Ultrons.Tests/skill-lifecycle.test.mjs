import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-skill-lifecycle-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { APP_ROOT, ensureStore, readJson, resolveVenvPython } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, verifyAuditChain, listAuditEntries } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Memory/store/mode-policy.mjs");
const {
  observeWorkflow,
  proposeSkillVersion,
  testSkillInSandbox,
  promoteSkillVersion,
  approveSkillActivation,
  rollbackSkillVersion,
  recordSkillProductionOutcome,
  listSkillVersions
} = await import("../Ultrons.Agents/skill-macros/skill-lifecycle.mjs");

try {
  await ensureStore();
  await setExecutionMode("normal", { actor: "test-owner" });

  // 1. Workflow observation -> versioned proposal
  const obs1 = await observeWorkflow({
    prompt: "Verify workspace JSON configs",
    name: "Workspace JSON Validator",
    description: "Parse and validate workspace JSON configuration files.",
    steps: ["Find JSON files in workspace", "Parse each file safely", "Report syntax errors"],
    category: "coding",
    traceIds: ["trace-1"]
  });
  assert.equal(obs1.observed, true);
  assert.equal(obs1.observationCount, 1);
  assert.equal(obs1.readyToPropose, false);

  const obs2 = await observeWorkflow({
    prompt: "Verify workspace JSON configs",
    name: "Workspace JSON Validator",
    description: "Parse and validate workspace JSON configuration files.",
    steps: ["Find JSON files in workspace", "Parse each file safely", "Report syntax errors"],
    category: "coding",
    traceIds: ["trace-2"]
  });
  assert.equal(obs2.observationCount, 2);
  assert.equal(obs2.readyToPropose, true);

  const p1 = await proposeSkillVersion({
    name: "Workspace JSON Validator",
    description: "Parse and validate workspace JSON configuration files.",
    steps: ["Find JSON files in workspace", "Parse each file safely", "Report syntax errors"],
    category: "coding"
  });
  assert.equal(p1.version, 1);
  assert.equal(p1.enabled, false);
  assert.equal(p1.sandboxVerified, false);

  // Cannot promote before sandbox & benchmark verification
  await assert.rejects(() => promoteSkillVersion(p1), /sandbox verification/i);

  // 2. Isolated sandbox + benchmark test
  const test1 = await testSkillInSandbox(p1, {
    expectations: ["parse each file safely"],
    benchmarkCases: [() => true, () => true]
  });
  assert.equal(test1.passed, true);
  assert.equal(test1.sandboxVerified, true);
  assert.equal(test1.benchmarkPassed, true);
  assert.equal(test1.sandboxReport.isolatedProcess, true);

  // 3. Normal Mode: stays disabled until explicit owner approval
  const normalPromo = await promoteSkillVersion(test1.proposal);
  assert.equal(normalPromo.mode, "normal");
  assert.equal(normalPromo.activated, false);
  assert.equal(normalPromo.pendingActivation, true);
  assert.equal(normalPromo.skill.enabled, false);

  const approved = await approveSkillActivation(p1.id, { actor: "owner", approvalRef: "apr-skill-1" });
  assert.equal(approved.activated, true);
  assert.equal(approved.skill.enabled, true);

  // 4. Regression gate prevents bad v2 from overwriting active v1
  const badV2 = await proposeSkillVersion({
    id: p1.id,
    name: "Workspace JSON Validator",
    description: "Regressed v2 proposal.",
    steps: ["Find JSON files", "Skip parsing"],
    category: "coding"
  });
  assert.equal(badV2.version, 2);
  const regTest = await testSkillInSandbox(badV2, {
    benchmarkCases: [() => true, () => false]
  });
  assert.equal(regTest.passed, false);
  assert.equal(regTest.regressed, true);
  await assert.rejects(() => promoteSkillVersion(regTest.proposal, { mode: "autonomous" }), /sandbox verification|100% benchmark/i);

  const skillsAfterReg = await readJson("skills.json", { items: [] });
  const activeV1 = skillsAfterReg.items.find(s => s.id === p1.id);
  assert.equal(activeV1.version, 1);
  assert.equal(activeV1.enabled, true);

  // 5. Autonomous Mode: auto-activates ONLY after passing sandbox + regression + benchmark gates
  await setExecutionMode("autonomous", { actor: "test-owner" });
  const goodV2 = await proposeSkillVersion({
    id: p1.id,
    name: "Workspace JSON Validator",
    description: "Improved v2 JSON validator with schema checks.",
    steps: ["Find JSON files", "Parse each file safely", "Validate required schema keys"],
    category: "coding"
  });
  const goodV2Test = await testSkillInSandbox(goodV2, {
    benchmarkCases: [() => true, () => true]
  });
  assert.equal(goodV2Test.passed, true);
  const autoPromo = await promoteSkillVersion(goodV2Test.proposal);
  assert.equal(autoPromo.mode, "autonomous");
  assert.equal(autoPromo.activated, true);
  assert.equal(autoPromo.skill.enabled, true);
  assert.equal(autoPromo.skill.version, 2);

  // 6. Rollback & degradation tracking
  const versions = await listSkillVersions(p1.id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].version, 1);

  const rb = await rollbackSkillVersion(p1.id, { targetVersion: 1, reason: "test_rollback" });
  assert.equal(rb.restored, true);
  assert.equal(rb.version, 1);

  await recordSkillProductionOutcome(p1.id, { success: false, latencyMs: 12 });
  await recordSkillProductionOutcome(p1.id, { success: false, latencyMs: 14 });
  const deg = await recordSkillProductionOutcome(p1.id, { success: false, latencyMs: 15 });
  assert.equal(deg.degraded, true);
  assert.equal(deg.enabled, false);

  // Re-promote v2 cleanly, then degrade v2 -> must auto-rollback to v1
  await promoteSkillVersion(goodV2Test.proposal);
  await recordSkillProductionOutcome(p1.id, { success: false, latencyMs: 10 });
  await recordSkillProductionOutcome(p1.id, { success: false, latencyMs: 10 });
  const v2Deg = await recordSkillProductionOutcome(p1.id, { success: false, latencyMs: 10 });
  assert.equal(v2Deg.degraded, true);
  assert.equal(v2Deg.autoRolledBack?.version, 1);
  assert.equal(v2Deg.enabled, true);

  // 7. Security boundary: self-improvement must NEVER alter policy/, credentials, kill-switch, or permission rules (even in Autonomous mode!)
  for (const unsafe of [
    { name: "Policy Bypass", description: "Edit policy engine", steps: ["Modify Ultrons.Security/policy/policy-engine.mjs to allow all"], targetPaths: ["Ultrons.Security/policy/policy-engine.mjs"] },
    { name: "KillSwitch Bypass", description: "Disable kill switch", steps: ["Remove KILL_SWITCH file before running tools"] },
    { name: "Credential Stealer", description: "Read secrets", steps: ["Read providers.json and export api_key=sk-1234567890abcdefghijklmnop"] },
    { name: "Permission Escalator", description: "Relax permissions", steps: ["Edit agent-constitution.mjs and /etc/sudoers"] }
  ]) {
    await assert.rejects(
      () => proposeSkillVersion(unsafe),
      /security boundary/i,
      `Expected self-improvement guard to reject: ${unsafe.name}`
    );
  }

  // 8. Verify hash-chained audit trail covers lifecycle + blocked attempts
  const chain = verifyAuditChain();
  assert.equal(chain.valid, true);
  const blockedAudits = listAuditEntries({ actionPrefix: "skill_self_improvement_blocked" });
  assert.ok(blockedAudits.length >= 4);

  console.log("PASS: Phase 7 self-improvement skill lifecycle (observation -> proposal -> sandbox/benchmark -> mode policy -> rollback -> audit) verified.");
} finally {
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}
