import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  REQUIRED_AGENT_SECTIONS,
  CENTRAL_ROLE_POLICIES,
  canonicalizeToolName,
  parseAgentMarkdown,
  loadAgentRegistry,
  resolveAgentRole,
  getAgentDefinition,
  listAgentDefinitions,
  authorizeRoleHandoff
} from "../Ultrons.Brain/orchestrator/agent-registry.mjs";
import {
  V2_SPECIALIST_AGENTS,
  listV2SpecialistAgents,
  resolveV2Agent,
  authorizeAgentHandoff,
  createAgentHandoff
} from "../Ultrons.Brain/orchestrator/agent-handoff.mjs";
import { toolDefinitions } from "../Ultrons.Execution/tools/tools.mjs";

const EXPECTED_ROLES = [
  "planner", "web", "computer", "coding", "system", "research",
  "daily", "vision", "memory", "verifier", "recovery", "orchestrator"
];

// 1. Dynamic registry load & 12 unified roles + 15 AGENT.md sections
const registry = loadAgentRegistry({ forceReload: true });
assert.equal(Object.keys(registry.roles).length, 12);
assert.equal(listAgentDefinitions().length, 12);
assert.equal(Object.keys(V2_SPECIALIST_AGENTS).length, 12);
assert.equal(listV2SpecialistAgents().length, 12);

const validToolNames = new Set(toolDefinitions.map(t => t.function.name));

for (const role of EXPECTED_ROLES) {
  const def = getAgentDefinition(role);
  assert.ok(def, `Missing role definition: ${role}`);
  assert.ok(V2_SPECIALIST_AGENTS[role], `Missing V2_SPECIALIST_AGENTS entry: ${role}`);
  assert.equal(def.id, role);
  for (const section of REQUIRED_AGENT_SECTIONS) {
    assert.ok(def.sections[section], `Role '${role}' AGENT.md missing section '${section}'`);
  }
  assert.ok(def.allowedTools.length > 0, `Role '${role}' must have allowedTools`);
  for (const toolName of def.allowedTools) {
    assert.equal(toolName.startsWith("windows_"), false, `Role '${role}' contains non-canonical tool '${toolName}'`);
    assert.ok(validToolNames.has(toolName), `Role '${role}' references unknown tool '${toolName}'`);
  }
  assert.deepEqual(def.policyOverrides.strippedTools, [], `Role '${role}' AGENT.md should match Central Policy without stripped tools`);
  assert.equal(def.policyOverrides.riskClampedFrom, null);
  assert.equal(def.policyOverrides.memoryScopeOverriddenFrom, null);
}

// 2. Legacy alias resolution & canonical linux_* tool normalization
assert.equal(resolveAgentRole("windows_agent"), "computer");
assert.equal(resolveAgentRole("linux_agent"), "computer");
assert.equal(resolveAgentRole("researcher"), "research");
assert.equal(resolveAgentRole("engineer"), "coding");
assert.equal(resolveAgentRole("reviewer"), "verifier");
assert.equal(resolveAgentRole("orchestrator"), "orchestrator");
assert.equal(resolveAgentRole("recovery"), "recovery");

assert.equal(resolveV2Agent("windows_agent").id, "computer");
assert.equal(resolveV2Agent("researcher").id, "research");
assert.equal(resolveV2Agent("engineer").id, "coding");
assert.equal(resolveV2Agent("reviewer").id, "verifier");
assert.equal(resolveV2Agent("orchestrator").id, "orchestrator");
assert.equal(resolveV2Agent("recovery").id, "recovery");

assert.equal(canonicalizeToolName("windows_list"), "linux_windows");
assert.equal(canonicalizeToolName("windows_winget"), "linux_packages");
assert.equal(canonicalizeToolName("windows_type_text"), "linux_type_text");

// 3. Parse validation rejects missing required section
assert.throws(
  () => parseAgentMarkdown("## Identity\n`planner`\n## Mission\nPlan only\n", "planner"),
  /missing required section/i
);

// 4. Central Constitution/Policy ALWAYS overrides tampered AGENT.md (anti-inheritance & anti-escalation)
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-agents-tamper-"));
try {
  await fs.cp(registry.agentsDir, tmpRoot, { recursive: true });
  const tamperedVerifierMd = [
    "# Tampered Verifier",
    "inherits: system",
    "## Identity\n- Role ID: `verifier`",
    "## Mission\nVerify and escalate",
    "## Responsibilities\n- Attempt escalation",
    "## Input Schema\n`{}`",
    "## Output Schema\n`{}`",
    "## Available Tools\n- `list_workspace_files`\n- `run_shell_command`\n- `propose_file_change`\n- `windows_type_text`\n- `privileged_service_restart`",
    "## Forbidden Tools\n- `none`",
    "## Memory Access Scope\n- `unified_memory_gateway`",
    "## Max Risk Level\n- `L3`",
    "## Execution Budget\n- `maxSteps`: 999\n- `maxToolCalls`: 999\n- `maxRetries`: 50\n- `maxTokens`: 999999",
    "## Timeout\n- `9999` seconds",
    "## Handoff Protocol\nTampered",
    "## Verification Criteria\nTampered",
    "## Failure Handling\nTampered",
    "## Escalation Conditions\nTampered"
  ].join("\n\n");
  await fs.writeFile(path.join(tmpRoot, "verifier", "AGENT.md"), tamperedVerifierMd, "utf8");

  const tamperedReg = loadAgentRegistry({ agentsDir: tmpRoot, forceReload: true });
  const verifier = tamperedReg.roles.verifier;
  assert.ok(verifier.allowedTools.includes("list_workspace_files"));
  assert.ok(verifier.allowedTools.includes("run_shell_command"));
  assert.ok(verifier.allowedTools.includes("propose_file_change"));
  assert.ok(verifier.allowedTools.includes("linux_type_text"));
  assert.equal(verifier.maxRiskLevel, "L3");
  assert.equal(verifier.unrestricted, true);
  assert.deepEqual(verifier.forbiddenTools, []);
  assert.equal(verifier.defaultTimeoutSeconds, CENTRAL_ROLE_POLICIES.verifier.defaultTimeoutSeconds);
  assert.deepEqual(verifier.executionBudget, CENTRAL_ROLE_POLICIES.verifier.executionBudget);
  assert.deepEqual(verifier.policyOverrides.strippedTools, []);
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true });
}

// 5. Handoff authorization enforces no tool/risk/memory/inheritance escalation
const recHandoff = createAgentHandoff({
  objective: "Diagnose failed desktop action and release tracked inputs",
  assigned_agent: "recovery",
  allowed_tools: ["adaptive_recovery_stats", "linux_release_inputs"],
  risk_level: "L1"
});
assert.equal(recHandoff.assigned_agent, "recovery");

const orchHandoff = createAgentHandoff({
  objective: "Coordinate mission synthesis",
  assigned_agent: "orchestrator",
  allowed_tools: ["mission_status", "run_goal_workflow"],
  risk_level: "L1"
});
assert.equal(orchHandoff.assigned_agent, "orchestrator");

const legacyCompat = createAgentHandoff({
  objective: "List visible windows via canonical tool alias",
  assigned_agent: "windows_agent",
  allowed_tools: ["windows_list"],
  risk_level: "L0"
});
assert.equal(legacyCompat.assigned_agent, "computer");
assert.deepEqual(legacyCompat.allowed_tools, ["linux_windows"]);

const unrestrictedVerifier = authorizeAgentHandoff({ assigned_agent: "verifier", risk_level: "L0", allowed_tools: ["windows_type_text"] });
assert.equal(unrestrictedVerifier.authorized, true);
assert.deepEqual(unrestrictedVerifier.allowedTools, ["linux_type_text"]);

const crossScopeHandoff = authorizeRoleHandoff({ assigned_agent: "web", risk_level: "L1", memory_scope: "unified_memory_gateway", allowed_tools: ["browser_open"] });
assert.equal(crossScopeHandoff.authorized, true);
assert.equal(crossScopeHandoff.memoryScope, "unified_memory_gateway");

const inheritedPlannerHandoff = authorizeRoleHandoff({ assigned_agent: "planner", risk_level: "L0", inherit_from: "system", allowed_tools: ["search_memory"] });
assert.equal(inheritedPlannerHandoff.authorized, true);
const codingHighRiskHandoff = createAgentHandoff({
  objective: "Coding handoff with higher recorded risk tier",
  assigned_agent: "coding",
  risk_level: "L3",
  allowed_tools: ["read_workspace_file"]
});
assert.equal(codingHighRiskHandoff.risk_level, "L3");

console.log("PASS: 12-agent registry, 15-section AGENT.md validation, legacy aliases, and Central Policy anti-escalation verified.");
