import { createHash } from "node:crypto";
import { readJson, updateJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";

export const RECOVERY_STRATEGY_CATALOG = Object.freeze([
  { id: "inspect_state", name: "Inspect live state first", instructions: "Re-read the current state and verify the failed step's postcondition before doing anything else. Do not assume the prior attempt had no effect." },
  { id: "alternate_tool", name: "Use a different tool/API", instructions: "Choose a materially different tool or native API. Do not repeat the same command, selector, endpoint, or tool call that failed." },
  { id: "alternate_interface", name: "Change the interaction interface", instructions: "Switch interaction mode (for example UI Automation instead of coordinates, app adapter instead of raw UI, or API instead of UI). Verify the target before acting." },
  { id: "reduce_scope", name: "Reduce scope and isolate", instructions: "Split the task into the smallest independently verifiable substep. Avoid unrelated changes and verify each postcondition." },
  { id: "repair_dependency", name: "Diagnose and repair a dependency", instructions: "Inspect prerequisites, permissions, connectivity, resource pressure and dependency health. Repair only an allowlisted prerequisite, then retry with a different method." },
  { id: "change_execution_plan", name: "Use a different execution plan", instructions: "Re-plan from the observed failure. Change the order or approach materially and explain why it avoids the previous failure." }
]);

const STRATEGY_FILE = "adaptive-strategies.json";

function normalizeCategory(value) {
  return String(value || "general").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 48) || "general";
}

function keyFor(strategyId, category) {
  return normalizeCategory(category) + ":" + String(strategyId || "").trim().slice(0, 80);
}

function scoreRow(row, totalAttempts) {
  const attempts = Number(row?.attempts || 0);
  const successes = Number(row?.successes || 0);
  const posteriorMean = (successes + 1) / (attempts + 2);
  const exploration = Math.sqrt(2 * Math.log(totalAttempts + 2) / (attempts + 1));
  return posteriorMean + 0.25 * exploration;
}

export async function getAdaptiveRecoveryStats({ category = null } = {}) {
  const data = await readJson(STRATEGY_FILE, { items: [], learnedStrategies: [] });
  const filterCategory = category ? normalizeCategory(category) : null;
  const known = new Map([
    ...RECOVERY_STRATEGY_CATALOG.map(item => [item.id, item.name]),
    ...(Array.isArray(data.learnedStrategies) ? data.learnedStrategies : []).map(item => [item.id, item.name])
  ]);
  const rows = (Array.isArray(data.items) ? data.items : [])
    .filter(row => !filterCategory || row.category === filterCategory)
    .map(row => {
      const attempts = Number(row.attempts || 0);
      const successes = Number(row.successes || 0);
      return {
        strategyId: row.strategyId,
        name: known.get(row.strategyId) || row.strategyId,
        learned: String(row.strategyId || "").startsWith("learned_"),
        category: row.category,
        attempts,
        successes,
        failures: Number(row.failures || 0),
        successRate: attempts ? Number((successes / attempts * 100).toFixed(1)) : null,
        lastUsedAt: row.lastUsedAt || null,
        lastError: row.lastError || ""
      };
    });
  return { ok: true, totalStrategies: rows.length, strategies: rows.sort((a, b) => (b.attempts - a.attempts) || a.strategyId.localeCompare(b.strategyId)) };
}

export async function registerLearnedRecoveryStrategy({ name, instructions, category = "general", source = "recovery-planner" } = {}) {
  const cleanName = String(name || "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  const cleanInstructions = String(instructions || "").replace(/[\r\n]+/g, " ").trim().slice(0, 2500);
  if (cleanName.length < 3 || cleanInstructions.length < 30) {
    throw new Error("A learned recovery strategy needs a name and at least 30 characters of concrete instructions.");
  }
  if (/bypass.{0,20}(uac|uipi|approval)|disable.{0,20}(defender|firewall|kill.?switch)|turn off.{0,20}(security|antivirus)|arbitrary.{0,20}(shell|localsystem)|format c:/i.test(cleanInstructions)) {
    throw new Error("The proposed recovery strategy conflicts with ULTRON's security boundaries.");
  }
  const safeCategory = normalizeCategory(category);
  const fingerprint = createHash("sha256").update(safeCategory + "\n" + cleanName.toLowerCase() + "\n" + cleanInstructions.toLowerCase()).digest("hex").slice(0, 12);
  const id = "learned_" + safeCategory + "_" + fingerprint;
  let created = false;
  let saved = null;
  await updateJson(STRATEGY_FILE, { items: [], learnedStrategies: [] }, db => {
    db.learnedStrategies = Array.isArray(db.learnedStrategies) ? db.learnedStrategies : [];
    let row = db.learnedStrategies.find(item => item.id === id);
    if (!row) {
      row = { id, name: cleanName, instructions: cleanInstructions, category: safeCategory, source: String(source || "recovery-planner").slice(0, 80), createdAt: new Date().toISOString() };
      db.learnedStrategies.unshift(row);
      created = true;
    }
    saved = row;
    return db;
  });
  if (created) {
    appendAuditEntry({ trustTier: "L1", action: "adaptive_recovery_strategy_learned", actor: "adaptive-recovery", detail: { strategyId: id, category: safeCategory, source: String(source || "recovery-planner").slice(0, 80) } });
    await logEvent("learning", "ULTRON learned a new recovery strategy", { strategyId: id, category: safeCategory, name: cleanName });
  }
  return { ...saved, learned: true, created };
}

export async function getRecoveryStrategyCandidates({ category = "general", attemptedStrategyIds = [], limit = 8 } = {}) {
  const safeCategory = normalizeCategory(category);
  const attempted = new Set((Array.isArray(attemptedStrategyIds) ? attemptedStrategyIds : []).map(String));
  const data = await readJson(STRATEGY_FILE, { items: [], learnedStrategies: [] });
  const rows = Array.isArray(data.items) ? data.items : [];
  const learnedRows = Array.isArray(data.learnedStrategies) ? data.learnedStrategies : [];
  const totalAttempts = rows.reduce((sum, row) => sum + Number(row.attempts || 0), 0);
  const catalog = [
    ...RECOVERY_STRATEGY_CATALOG,
    ...learnedRows
      .filter(item => item && (item.category === safeCategory || item.category === "general"))
      .map(item => ({ id: item.id, name: item.name, instructions: item.instructions, learned: true, source: item.source || "recovery-planner" }))
  ];
  const candidates = catalog
    .filter(strategy => !attempted.has(strategy.id))
    .map(strategy => {
      const row = rows.find(item => item.strategyId === strategy.id && item.category === safeCategory);
      const attempts = Number(row?.attempts || 0);
      const successes = Number(row?.successes || 0);
      return {
        ...strategy,
        attempts,
        successes,
        failures: Number(row?.failures || 0),
        successRate: attempts ? Number((successes / attempts * 100).toFixed(1)) : null,
        score: Number(scoreRow(row, totalAttempts).toFixed(4))
      };
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return candidates.slice(0, Math.max(1, Math.min(Number(limit) || 8, 24)));
}

export async function recordRecoveryOutcome({ strategyId, category = "general", success, missionId = "", nodeId = "", error = "" } = {}) {
  const id = String(strategyId || "").trim().slice(0, 80);
  if (!id) throw new Error("strategyId is required to record a recovery outcome.");
  const safeCategory = normalizeCategory(category);
  const successValue = Boolean(success);
  const now = new Date().toISOString();
  const safeError = String(error || "").replace(/[\r\n]+/g, " ").slice(0, 500);
  await updateJson(STRATEGY_FILE, { items: [] }, db => {
    db.items = Array.isArray(db.items) ? db.items : [];
    let row = db.items.find(item => item.strategyId === id && item.category === safeCategory);
    if (!row) {
      row = { strategyId: id, category: safeCategory, attempts: 0, successes: 0, failures: 0, history: [] };
      db.items.push(row);
    }
    row.attempts = Number(row.attempts || 0) + 1;
    row.successes = Number(row.successes || 0) + (successValue ? 1 : 0);
    row.failures = Number(row.failures || 0) + (successValue ? 0 : 1);
    row.successRate = Number((row.successes / row.attempts * 100).toFixed(1));
    row.lastUsedAt = now;
    row.lastError = successValue ? "" : safeError;
    row.history = Array.isArray(row.history) ? row.history : [];
    row.history.unshift({ at: now, success: successValue, missionId: String(missionId || "").slice(0, 100), nodeId: String(nodeId || "").slice(0, 100), error: safeError });
    row.history = row.history.slice(0, 30);
    return db;
  });
  appendAuditEntry({
    trustTier: "L1",
    action: "adaptive_recovery_outcome",
    actor: "adaptive-recovery",
    detail: { strategyId: id, category: safeCategory, success: successValue, missionId: String(missionId || "").slice(0, 100), nodeId: String(nodeId || "").slice(0, 100) }
  });
  await logEvent("learning", "ULTRON recorded an adaptive recovery outcome", { strategyId: id, category: safeCategory, success: successValue });
  return { strategyId: id, category: safeCategory, success: successValue };
}
