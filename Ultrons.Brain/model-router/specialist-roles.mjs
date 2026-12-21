export const SPECIALIST_MODEL_ROLES = Object.freeze({
  fast: {
    description: "Low-latency chat and deterministic tool selection",
    fallback: "fast",
    recommendedTemperature: 0.2,
    maxTokensHint: 768,
    reasoningEffort: "low"
  },
  planner: {
    description: "Structured goal decomposition and dependency planning",
    fallback: "analysis",
    recommendedTemperature: 0.15,
    maxTokensHint: 1400,
    reasoningEffort: "medium"
  },
  deep: {
    description: "Long-horizon reasoning, research and recovery",
    fallback: "analysis",
    recommendedTemperature: 0.25,
    maxTokensHint: 1800,
    reasoningEffort: "high"
  },
  vision: {
    description: "Screenshot and visual UI interpretation",
    fallback: "analysis",
    recommendedTemperature: 0.15,
    maxTokensHint: 1200,
    reasoningEffort: "medium"
  },
  engineer: {
    description: "Code generation, debugging and review",
    fallback: "analysis",
    recommendedTemperature: 0.1,
    maxTokensHint: 2048,
    reasoningEffort: "high"
  }
});

const AGENT_DEFAULT_SPECIALIST = Object.freeze({
  ULTRON: "planner",
  JARVIS: "fast",
  FRIDAY: "engineer",
  MAYA: "deep",
  PRERONA: "fast"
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
    recommendedTemperature: definition.recommendedTemperature,
    maxTokensHint: definition.maxTokensHint,
    reasoningEffort: definition.reasoningEffort,
    source: config?.model ? "single_brain_model" : (model ? "legacy_single_model_fallback" : "unconfigured"),
    configured: Boolean(model)
  };
}

export function resolveCognitiveProfile({ role = "", agentId = "", text = "", taskType = "", config = {} } = {}) {
  const normalizedRole = String(role || "").trim().toLowerCase();
  const normalizedAgent = String(agentId || "").trim().toUpperCase();
  let selectedRole = SPECIALIST_MODEL_ROLES[normalizedRole] ? normalizedRole : (AGENT_DEFAULT_SPECIALIST[normalizedAgent] || "fast");
  const lower = String(text || "").toLowerCase();
  if (!SPECIALIST_MODEL_ROLES[normalizedRole]) {
    if (taskType === "coding" || /\b(patch|refactor|debug|test|git|diff|bug|code)\b/i.test(lower)) selectedRole = "engineer";
    else if (/\b(plan|dag|mission|recover|root cause|compare|research|analyze|architecture)\b/i.test(lower) || String(text || "").length > 350) {
      selectedRole = normalizedAgent === "ULTRON" ? "planner" : "deep";
    } else if (/\b(screenshot|image|screen|ui|visual|icon|window)\b/i.test(lower)) {
      selectedRole = "vision";
    }
  }
  const base = resolveSpecialistProfile(selectedRole, config);
  return {
    ...base,
    agentId: normalizedAgent || null,
    singleBrainEnforced: true
  };
}
