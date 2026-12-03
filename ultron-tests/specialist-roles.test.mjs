import assert from "node:assert/strict";
import { resolveSpecialistProfile, SPECIALIST_MODEL_ROLES } from "../ultron-core/ultron-model-router/specialist-roles.mjs";

assert.deepEqual(Object.keys(SPECIALIST_MODEL_ROLES), ["fast", "planner", "deep", "vision", "engineer"]);
assert.equal(resolveSpecialistProfile("fast", { model: "small", fastModel: "fast-local" }).model, "fast-local");
assert.equal(resolveSpecialistProfile("planner", { model: "small", analysisModel: "reasoner" }).model, "reasoner");
assert.deepEqual(
  (({ model, provider }) => ({ model, provider }))(resolveSpecialistProfile("vision", { model: "default", specialists: { vision: { model: "vision-model", provider: "cloud" } } })),
  { model: "vision-model", provider: "cloud" }
);
assert.throws(() => resolveSpecialistProfile("unknown", {}), /unknown ULTRON specialist role/i);
console.log("PASS: five configurable specialist model profiles and safe fallback resolution");
