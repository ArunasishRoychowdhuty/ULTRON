import assert from "node:assert/strict";
import {
  AGENT_CONSTITUTION,
  AGENT_CONSTITUTION_VERSION,
  buildAgentSystemPrompt
} from "../Ultrons.Brain/orchestrator/agent-constitution.mjs";

assert.equal(AGENT_CONSTITUTION_VERSION, "1.1.0");
assert.ok(AGENT_CONSTITUTION.length <= 2700, "Operating constitution should stay compact for 8 GB local-model context budgets.");
for (const required of [
  "one canonical memory system",
  "observe current state",
  "independently verify",
  "PolicyKit",
  "single Desktop Actor",
  "confidence",
  "disabled skill",
  "owner approval",
  "not a claim of consciousness",
  "autonomously"
]) {
  assert.ok(AGENT_CONSTITUTION.toLowerCase().includes(required.toLowerCase()), "Missing constitution invariant: " + required);
}
const prompt = buildAgentSystemPrompt("You are the Windows operator.", "Current session: interactive");
assert.ok(prompt.indexOf("ULTRON OPERATING CONSTITUTION") < prompt.indexOf("CURRENT ROLE MODE"));
assert.ok(prompt.includes("You are the Windows operator."));
assert.ok(prompt.includes("Current session: interactive"));
assert.equal(buildAgentSystemPrompt("", "").includes("CURRENT ROLE MODE"), false);

console.log("PASS: shared ULTRON operating constitution, decision loop, evidence and learning invariants");
