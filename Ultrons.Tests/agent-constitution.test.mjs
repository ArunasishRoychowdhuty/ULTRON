import assert from "node:assert/strict";
import {
  AGENT_CONSTITUTION,
  AGENT_CONSTITUTION_VERSION,
  buildAgentSystemPrompt
} from "../Ultrons.Brain/orchestrator/agent-constitution.mjs";

assert.equal(AGENT_CONSTITUTION_VERSION, "1.4.0");
assert.ok(AGENT_CONSTITUTION.length <= 1500, "Operating constitution should stay lean and deduplicated.");
for (const required of [
  "one canonical memory system",
  "observe current state",
  "independently verify",
  "single Desktop Actor",
  "confidence",
  "sandbox and benchmark gates pass",
  "emergency kill-switch",
  "catastrophic destructive guard",
  "not a claim of consciousness",
  "autonomously"
]) {
  assert.ok(AGENT_CONSTITUTION.toLowerCase().includes(required.toLowerCase()), "Missing constitution invariant: " + required);
}

for (const personaId of ["ULTRON", "JARVIS", "MAYA", "FRIDAY"]) {
  const prompt = buildAgentSystemPrompt("Role: " + personaId, "Current session: interactive", { personaId });
  assert.ok(prompt.includes("Role: " + personaId));
  assert.ok(prompt.includes("COMMUNICATION — NATURAL, HUMAN-FIRST CONVERSATION"));
  assert.ok(prompt.includes("This shared conversation policy applies to ULTRON, JARVIS, MAYA and FRIDAY"));
  assert.ok(prompt.includes("When the person answers a preference question, carry that answer forward"));
  assert.ok(prompt.includes("search and verify relevant evidence"));
  assert.ok(!prompt.includes("PROACTIVE OPERATION — EXCEPTION-BASED HUMAN NOTIFICATION"), "Interactive turns must omit proactive notification policy");
  const proactivePrompt = buildAgentSystemPrompt("Role: " + personaId, "Proactive monitor", { personaId, proactive: true });
  assert.ok(proactivePrompt.includes("PROACTIVE OPERATION — EXCEPTION-BASED HUMAN NOTIFICATION"));
}

const compactPrompt = buildAgentSystemPrompt("Role: MAYA", "", { compact: true, personaId: "MAYA" });
assert.ok(compactPrompt.includes("NATURAL HUMAN-FIRST CONVERSATION for ULTRON, JARVIS, MAYA and FRIDAY only"));
assert.ok(compactPrompt.includes("LENGTH CONTRACT"));
assert.ok(!compactPrompt.includes("PRERONA DISTINCT MODE"));

const preronaPrompt = buildAgentSystemPrompt("Role: PRERONA", "Current mood context", { personaId: "PRERONA" });
assert.ok(preronaPrompt.includes("PRERONA — DISTINCT PERSONAL CONVERSATION MODE"));
assert.ok(preronaPrompt.includes("romantic, playfully stubborn"));
assert.ok(preronaPrompt.includes("music/media"));
assert.ok(preronaPrompt.includes("quick web_research/open_url"));
assert.ok(preronaPrompt.includes("age-appropriate and caring"));
assert.ok(!preronaPrompt.includes("COMMUNICATION — NATURAL, HUMAN-FIRST CONVERSATION"));
assert.ok(!preronaPrompt.includes("PROACTIVE OPERATION — EXCEPTION-BASED HUMAN NOTIFICATION"));
assert.ok(!preronaPrompt.includes("ratings, popularity/trend"));

const compactPreronaPrompt = buildAgentSystemPrompt("Role: PRERONA", "", { compact: true, personaId: "PRERONA" });
assert.ok(compactPreronaPrompt.includes("PRERONA DISTINCT MODE"));
assert.ok(compactPreronaPrompt.includes("romantic, playfully stubborn"));
assert.ok(compactPreronaPrompt.includes("music/songs/YouTube/MPRIS, quick website search"));
assert.ok(!compactPreronaPrompt.includes("NATURAL HUMAN-FIRST CONVERSATION for ULTRON"));

const conciseTestPrompt = buildAgentSystemPrompt("Role: ULTRON", "", { personaId: "ULTRON" });
assert.ok(conciseTestPrompt.includes("REPLY INTENT & LENGTH CONTRACT"));
assert.ok(compactPrompt.includes("INTENT & LENGTH CONTRACT"));

assert.equal(buildAgentSystemPrompt("", "").includes("CURRENT ROLE MODE"), false);

console.log("PASS: four-persona shared conversation policy, distinct persona routing, PRERONA-specific conversational policy, lean prompts and constitution invariants");
