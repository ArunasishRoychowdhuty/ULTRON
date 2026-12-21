import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-macro-opt-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { issueApprovalToken } = await import("../Ultrons.Memory/store/mode-policy.mjs");
const { executeTool, toolDefinitions } = await import("../Ultrons.Execution/tools/tools.mjs");
const { selectCompactToolsForPrompt } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { inspectLinuxSystem } = await import("../Ultrons.Execution/system/linux-manager.mjs");
const {
  compileSkillMacro,
  listSkillMacros,
  matchSkillMacro,
  runCompiledMacro
} = await import("../Ultrons.Agents/skill-macros/macro-compiler.mjs");

await ensureStore();

try {
  // 1. Compact tool routing keeps local 2048-ctx prompts minimal (< 1200 tokens vs ~5000 full)
  const fullTokens = Math.round(JSON.stringify(toolDefinitions).length / 4);
  assert.ok(fullTokens > 4000, "Full registry exceeds local 2048 ctx and needs compact selection");

  const camTools = selectCompactToolsForPrompt("ক্যামেরা আর মাইক চেক করো");
  const camNames = new Set(camTools.map(t => t.function.name));
  assert.ok(camNames.has("linux_system_inspect"), "Camera/mic query must select linux_system_inspect");
  assert.ok(camTools.length <= 10, `Focused camera/mic selection should stay compact (got ${camTools.length})`);
  assert.ok(Math.round(JSON.stringify(camTools).length / 4) < 900, "Focused compact schema must fit comfortably in 2048 ctx");

  const visionTools = selectCompactToolsForPrompt("স্ক্রিন দেখাও ও ক্যাপচার করো");
  const visionNames = new Set(visionTools.map(t => t.function.name));
  assert.ok(visionNames.has("linux_screen_capture"), "Screen capture query must select linux_screen_capture");
  assert.ok(visionTools.length <= 5, `Vision prompt should stay compact (got ${visionTools.length})`);

  const pcTools = selectCompactToolsForPrompt("Check my PC RAM and CPU");
  const pcNames = new Set(pcTools.map(t => t.function.name));
  assert.ok(pcNames.has("get_pc_status"), "PC RAM/CPU query must select get_pc_status");
  assert.ok(pcTools.length <= 4, `PC RAM/CPU query should not drag desktop automation tools (got ${pcTools.length})`);

  const bnPcTools = selectCompactToolsForPrompt("আমার পিসির বর্তমান র‍্যাম ও সিপিইউ অবস্থা সংক্ষেপে ব্যাখ্যা করো");
  const bnPcNames = new Set(bnPcTools.map(t => t.function.name));
  assert.ok(bnPcNames.has("get_pc_status"), "Bengali RAM/CPU query must select get_pc_status");
  assert.ok(bnPcTools.length <= 4, `Bengali RAM/CPU query should stay compact (got ${bnPcTools.length})`);

  // 2. Pure-Node storage fast path + hardware inspection TTL cache
  const storageRes = await inspectLinuxSystem("storage", { fresh: true });
  assert.equal(storageRes.ok, true);
  assert.ok(Array.isArray(storageRes.volumes) && storageRes.volumes.length >= 1);
  assert.equal(storageRes.volumes[0].fastPath, "node_statfs");

  const storageCached = await inspectLinuxSystem("storage");
  assert.equal(storageCached.cached, true, "Second storage query within TTL should hit cache");
  const storageFresh = await inspectLinuxSystem("storage", { fresh: true });
  assert.equal(storageFresh.cached, false, "Explicit fresh:true must bypass TTL cache");

  // 3. Zero-Token Deterministic Skill Macro JIT
  await assert.rejects(
    () => compileSkillMacro({
      name: "Unsafe Macro",
      triggers: ["bad macro"],
      steps: [{ tool: "privileged_service_restart", args: { service: "ufw" } }]
    }),
    /not in the deterministic safe macro allowlist/i
  );

  const macro = await compileSkillMacro({
    name: "Quick PC Health Snapshot",
    description: "Check PC status and app adapters without waking any LLM.",
    triggers: ["দ্রুত পিসি চেক", "quick health check"],
    steps: [
      { tool: "get_pc_status", args: {} },
      { tool: "list_app_adapters", args: {} }
    ]
  });
  assert.equal(macro.steps.length, 2);

  const listRes = await executeTool("list_skill_macros");
  assert.equal(listRes.ok, true);
  assert.ok(listRes.macros.some(m => m.id === macro.id));

  const matched = await matchSkillMacro("এখন দ্রুত পিসি চেক দাও");
  assert.equal(matched?.id, macro.id);

  const dryRes = await runCompiledMacro(macro.id, { dryRun: true });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.llmCalls, 0);

  const blockedRun = await executeTool("run_skill_macro", { macro: macro.id });
  assert.equal(blockedRun.ok, false);
  assert.equal(blockedRun.requiresOwnerApproval, true, "Normal Mode must gate run_skill_macro");
  const macroOpId = "macro-opt-run-" + macro.id;
  const { token: macroToken } = issueApprovalToken({
    tool: "run_skill_macro",
    args: { macro: macro.id },
    operationId: macroOpId,
    ownerIdentity: "owner"
  });
  const runRes = await executeTool("run_skill_macro", { macro: macro.id }, { approvalToken: macroToken, operationId: macroOpId });
  assert.equal(runRes.ok, true);
  assert.equal(runRes.llmCalls, 0);
  assert.equal(runRes.stepResults.length, 2);
  assert.ok(runRes.durationMs < 2000);

  const afterList = await listSkillMacros();
  assert.equal(afterList.find(m => m.id === macro.id)?.runCount, 1);

  console.log("ULTRON lightweight optimization & zero-LLM macro tests passed:", JSON.stringify({
    fullSchemaTokens: fullTokens,
    focusedCamTools: camTools.length,
    focusedVisionTools: visionTools.length,
    storageFastPath: storageRes.volumes[0].fastPath,
    macroDurationMs: runRes.durationMs
  }));
} finally {
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}
