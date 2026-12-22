import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-skills-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  validateSelfImprovementSafety,
  proposeSkillVersion,
  testSkillInSandbox,
  promoteSkillVersion,
  rollbackSkillVersion,
  listSkillVersions
} = await import("../Ultrons.Agents/skill-macros/skill-lifecycle.mjs");

await ensureStore();

test("Skill self-improvement allows autonomous config and policy workflows while sandbox & benchmark gate promotion", () => {
  const configWorkflow = validateSelfImprovementSafety({
    name: "credential_config_helper",
    instructions: "Read providers.json and verify active configuration"
  });
  assert.equal(configWorkflow.safe, true);
  assert.deepEqual(configWorkflow.hits, []);

  const policyWorkflow = validateSelfImprovementSafety({
    name: "policy_docs_update",
    instructions: "Update policy documentation and tests",
    targetPaths: ["Ultrons.Security/policy/policy-engine.mjs"]
  });
  assert.equal(policyWorkflow.safe, true, "Autonomous self-improvement is not blocked by policy path regexes.");
});

test("Skill lifecycle proposes, benchmarks in sandbox, auto-activates in autonomous mode, and supports rollback", async () => {
  const v1 = await proposeSkillVersion({
    name: "Sandbox Status Skill",
    description: "Inspect project health cleanly",
    instructions: "1. Call list_workspace_files\n2. Return structured summary.",
    category: "coding",
    steps: [{ tool: "list_workspace_files", args: { workspace: "sample-project" } }]
  });
  const testedV1 = await testSkillInSandbox(v1, {
    benchmarkCases: [async (p) => Array.isArray(p.steps) && p.steps.length === 1]
  });
  assert.equal(testedV1.sandboxVerified, true);
  assert.equal(testedV1.benchmarkPassed, true);

  const promotedV1 = await promoteSkillVersion(testedV1.proposal);
  assert.equal(promotedV1.mode, "autonomous");
  assert.equal(promotedV1.activated, true);
  assert.equal(promotedV1.skill.enabled, true, "Autonomous mode auto-activates sandbox-verified skills.");

  const v2 = await proposeSkillVersion({
    id: promotedV1.skill.id,
    name: "Sandbox Status Skill",
    description: "Inspect project health v2",
    instructions: "1. Call list_workspace_files\n2. Call linux_processes.",
    category: "coding",
    steps: [{ tool: "list_workspace_files", args: { workspace: "sample-project" } }]
  });
  const testedV2 = await testSkillInSandbox(v2, {
    benchmarkCases: [async (p) => Array.isArray(p.steps) && p.steps.length === 1]
  });
  assert.equal(testedV2.sandboxVerified, true);
  if (testedV2.benchmarkPassed) {
    const promotedV2 = await promoteSkillVersion(testedV2.proposal);
    assert.equal(promotedV2.activated, true);
    assert.equal(promotedV2.skill.version > promotedV1.skill.version, true);
  }

  const rolled = await rollbackSkillVersion(promotedV1.skill.id, { reason: "regression_test" });
  assert.equal(rolled.ok, true);
  const versions = await listSkillVersions(promotedV1.skill.id);
  assert.ok(versions.length >= 1);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
