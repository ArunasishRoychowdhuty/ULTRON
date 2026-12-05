import assert from "node:assert/strict";
import { resolveSpecialistProfile, SPECIALIST_MODEL_ROLES } from "../ultron-core/ultron-model-router/specialist-roles.mjs";

assert.deepEqual(Object.keys(SPECIALIST_MODEL_ROLES), ["fast", "planner", "deep", "vision", "engineer"]);

const config = {
  model: "ultron-brain-q4:latest",
  fastModel: "legacy-fast-model",
  analysisModel: "legacy-analysis-model",
  specialists: {
    vision: { model: "another-vision-download", provider: "cloud" },
    engineer: { model: "another-coding-download", provider: "local" }
  }
};
for (const role of Object.keys(SPECIALIST_MODEL_ROLES)) {
  const profile = resolveSpecialistProfile(role, config);
  assert.equal(profile.model, "ultron-brain-q4:latest");
  assert.equal(profile.provider, "auto");
  assert.equal(profile.configured, true);
}
assert.equal(resolveSpecialistProfile("deep", { fastModel: "legacy-only-model" }).model, "legacy-only-model");
assert.equal(resolveSpecialistProfile("planner", {}).configured, false);
assert.throws(() => resolveSpecialistProfile("unknown", {}), /unknown ULTRON specialist role/i);
console.log("PASS: five logical specialist roles share exactly one configured local brain model");
