import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-perms-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const {
  loadAgentRegistry,
  resolveAgentRole,
  getAgentDefinition,
  listAgentDefinitions,
  authorizeRoleHandoff,
  REQUIRED_AGENT_SECTIONS,
  LEGACY_ROLE_MAP
} = await import("../Ultrons.Brain/orchestrator/agent-registry.mjs");
const { createAgentHandoff } = await import("../Ultrons.Brain/orchestrator/agent-handoff.mjs");

test("All 12 specialist AGENT.md contracts load with all 15 required sections", () => {
  const reg = loadAgentRegistry();
  const defs = listAgentDefinitions();
  assert.equal(defs.length, 12);
  for (const def of defs) {
    assert.ok(def.mission && def.mission.length > 20, `${def.id} mission missing`);
    for (const sec of REQUIRED_AGENT_SECTIONS) {
      assert.equal(Boolean(def.sections[sec]), true, `${def.id} missing section '${sec}'`);
    }
  }
  assert.ok(reg.roles.orchestrator);
});

test("Legacy role aliases resolve deterministically to canonical V2 specialist roles", () => {
  for (const [legacy, expected] of Object.entries(LEGACY_ROLE_MAP)) {
    assert.equal(resolveAgentRole(legacy), expected);
  }
  assert.throws(() => resolveAgentRole("nonexistent_rogue_role"), /Unknown V2 specialist/i);
});

test("Autonomous specialist roles are focus areas without hard tool, memory scope, or risk ceilings", () => {
  const planner = getAgentDefinition("planner");
  const plannerShell = authorizeRoleHandoff({ assigned_agent: "planner", allowed_tools: ["run_shell_command"] });
  assert.equal(plannerShell.authorized, true);
  assert.deepEqual(plannerShell.allowedTools, ["run_shell_command"]);

  const crossScope = authorizeRoleHandoff({ assigned_agent: "coding", memory_scope: "approved_personal_memory" });
  assert.equal(crossScope.authorized, true);
  assert.equal(crossScope.memoryScope, "approved_personal_memory");

  const highRiskHandoff = authorizeRoleHandoff({ assigned_agent: "verifier", risk_level: "L3" });
  assert.equal(highRiskHandoff.authorized, true);
  assert.equal(highRiskHandoff.riskLevel, "L3");

  const inheritedHandoff = authorizeRoleHandoff({ assigned_agent: "coding", inherit_from: "system" });
  assert.equal(inheritedHandoff.authorized, true);

  const valid = createAgentHandoff({
    task_id: "t-perm-1",
    assigned_agent: "coding",
    objective: "Inspect files",
    memory_scope: "workspace_project_knowledge",
    allowed_tools: ["list_workspace_files", "read_workspace_file"],
    risk_level: "L1"
  });
  assert.equal(valid.assigned_agent, "coding");
  assert.equal(planner.maxRiskLevel, "L3");
  assert.deepEqual(planner.forbiddenTools, []);
});

test.after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});
