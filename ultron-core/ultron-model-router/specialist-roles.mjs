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
  const configured = config?.specialists?.[key] || {};
  const fallbackRole = definition.fallback;
  const model = String(configured.model || (fallbackRole === "fast"
    ? config.fastModel || config.model
    : config.analysisModel || config.model) || "").trim();
  const provider = ["local", "cloud"].includes(configured.provider) ? configured.provider : "auto";
  return {
    role: key,
    description: definition.description,
    model,
    provider,
    source: configured.model ? "specialist_override" : `fallback_${fallbackRole}`,
    configured: Boolean(model)
  };
}
