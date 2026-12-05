export const SPECIALIST_MODEL_ROLES = Object.freeze({
  fast: { description: "Low-latency chat and deterministic tool selection", fallback: "fast" },
  planner: { description: "Structured goal decomposition and dependency planning", fallback: "analysis" },
  deep: { description: "Long-horizon reasoning, research and recovery", fallback: "analysis" },
  vision: { description: "Screenshot and visual UI interpretation", fallback: "analysis" },
  engineer: { description: "Code generation, debugging and review", fallback: "analysis" }
});

export function resolveSpecialistProfile(role, config = {}) {
  const key = String(role || "fast").trim().toLowerCase();
  const definition = SPECIALIST_MODEL_ROLES[key];
  if (!definition) throw new Error(`Unknown ULTRON specialist role: ${key}`);

  // Specialist roles are cognitive modes of one shared brain, not separate
  // model downloads. The primary model is canonical; legacy fast/analysis
  // fields are read only as migration fallbacks when no primary is configured.
  const model = String(config?.model || config?.fastModel || config?.analysisModel || "").trim();
  return {
    role: key,
    description: definition.description,
    model,
    provider: "auto",
    source: config?.model ? "single_brain_model" : (model ? "legacy_single_model_fallback" : "unconfigured"),
    configured: Boolean(model)
  };
}
