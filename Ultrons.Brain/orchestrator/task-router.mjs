const SPECIALIST_TYPES = new Set([
  "deep_coding", "deep_research", "debugging",
  "architecture_review", "test_generation", "read_only_inspection"
]);
const SAFE_MODES = new Set(["read_only", "autonomous"]);

const TYPE_ALIASES = {
  general: "deep_research",
  research: "deep_research",
  analysis: "deep_research",
  coding: "deep_coding",
  development: "deep_coding",
  debug: "debugging",
  inspect: "read_only_inspection"
};

export function normalizeTaskType(rawType) {
  const key = String(rawType || "").trim().toLowerCase();
  if (SPECIALIST_TYPES.has(key)) return key;
  return TYPE_ALIASES[key] || "deep_research";
}

export function validateTask(task) {
  const errors=[];
  if(!task||typeof task!=="object"||Array.isArray(task))return ["Task must be a JSON object"];
  for(const key of ["taskId","taskType","objective","workspace","mode"]) {
    if(typeof task[key]!=="string"||!task[key].trim())errors.push("Missing/invalid "+key);
  }
  if(task.taskId&&task.taskId.length<8)errors.push("taskId must be at least 8 characters");
  if(!SPECIALIST_TYPES.has(task.taskType))errors.push("Unsupported taskType");
  if(!SAFE_MODES.has(task.mode))errors.push("Unsupported mode");
  if(task.objective&&task.objective.length>12000)errors.push("objective is too long");
  if(task.maxRuntimeSeconds!==undefined&&(!Number.isInteger(task.maxRuntimeSeconds)||task.maxRuntimeSeconds<30||task.maxRuntimeSeconds>1800))errors.push("maxRuntimeSeconds must be between 30 and 1800");
  if(task.maxSubagents!==undefined&&(!Number.isInteger(task.maxSubagents)||task.maxSubagents<0||task.maxSubagents>1))errors.push("maxSubagents must be 0 or 1 on this PC");
  return errors;
}
export function routeTask(task) {
  const errors=validateTask(task);
  if(errors.length)throw new Error(errors.join("; "));
  return {target:"ultron_unified_orchestrator",requiresApproval:false,maxRuntimeSeconds:task.maxRuntimeSeconds??900,maxSubagents:task.maxSubagents??1};
}
