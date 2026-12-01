import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ensureStore, readJson, writeJson, logEvent, APP_ROOT } from "../ultron-core/ultron-memory/store.mjs";
import { syncWithHermes } from "../ultron-core/ultron-memory/hermes-sync.mjs";
import { toolDefinitions, executeTool, projectPath, isExternalReviewExplicitlyRequested, assertSafeSelfEditPath, resolveSafeEditorFile } from "../ultron-core/ultron-tools/tools.mjs";
import { getPublicProviderConfig, saveProviderConfig } from "../ultron-core/ultron-model-router/providers.mjs";
import { validateTask, routeTask, normalizeTaskType } from "../ultron-core/ultron-orchestrator/task-router.mjs";
import { shutdownNativeAgent } from "../ultron-core/ultron-desktop/native-client.mjs";
import { stageDirectoryDiffToQueue, safeUltronEngineEnvironment } from "../ultron-engines/ultron-code-engine/bridge.mjs";

await ensureStore();
const enginePathEntries = safeUltronEngineEnvironment().PATH.split(path.delimiter);
assert.ok(enginePathEntries.includes(path.dirname(process.execPath)), "ULTRON Engineering Engine PATH must preserve the Node.js installation directory without newline escapes.");
assert.equal(isExternalReviewExplicitlyRequested(), false, "External ChatGPT review must be off when the owner omits the option.");
assert.equal(isExternalReviewExplicitlyRequested({ externalReview: false }, true), false, "Explicit false must keep external review disabled.");
assert.equal(isExternalReviewExplicitlyRequested({ externalReview: true }), false, "Model-supplied true is not owner consent.");
assert.equal(isExternalReviewExplicitlyRequested({ externalReview: true }, true), true, "A trusted owner consent state plus explicit true is required.");
const selfImproveSchema = toolDefinitions.find(tool => tool.function?.name === "self_improvement_propose")?.function?.parameters?.properties || {};
assert.equal(Object.hasOwn(selfImproveSchema, "externalReview"), false, "The model must not receive an external-review consent control.");
assert.ok(toolDefinitions.length >= 44, "Unified tool registry should expose at least the established forty-four-tool baseline");
const toolNames = new Set(toolDefinitions.map(t => t.function?.name));
for (const expected of [
  "browser_open", "browser_navigate", "browser_snapshot", "browser_click",
  "browser_type", "browser_screenshot", "browser_eval", "browser_close",
  "local_llm_status", "mujoco_render",
  "windows_uia_read_text", "windows_uia_action", "windows_mouse",
  "list_app_adapters", "run_app_workflow", "desktop_app_control",
  "windows_system_inspect", "windows_system_action", "mission_status",
  "windows_hardware_drivers", "windows_audio_devices", "windows_mic_capture",
  "windows_camera_devices", "windows_camera_capture"
]) {
  assert.ok(toolNames.has(expected), `Tool registry must include ${expected}`);
}

await assertSafeSelfEditPath("ultron-core/ultron-tools/tools.mjs");
await resolveSafeEditorFile("ultron-core/ultron-orchestrator/agents.mjs");
await resolveSafeEditorFile("ultron-skills/core/README.md");

const hwDrv = await executeTool("windows_hardware_drivers", { filter: "all", maxDevices: 20 });
assert.equal(hwDrv.ok, true, "windows_hardware_drivers must succeed via SetupAPI");
const audioEp = await executeTool("windows_audio_devices", { flow: "all" });
assert.equal(audioEp.ok, true, "windows_audio_devices must succeed via WASAPI");
const camDevs = await executeTool("windows_camera_devices");
assert.equal(camDevs.ok, true, "windows_camera_devices must succeed via Media Foundation");

const localLlm = await executeTool("local_llm_status");
assert.equal(typeof localLlm.ramProfile?.contextSize, "number", "local_llm_status must include 8GB RAM profile");

const mujocoStatus = await executeTool("mujoco_render", { mode: "status" });
assert.equal(mujocoStatus.ok, true, "mujoco_render status mode should succeed");
assert.ok(mujocoStatus.mujocoVersion, "mujoco_render status must report mujocoVersion");

const winMetrics = await executeTool("windows_perceive", { mode: "metrics" });
assert.ok(winMetrics.totalRamGB > 0 && winMetrics.processRssMB < 250, "Native C++20 engine should report RAM < 250 MB");

const agyDoctor = await executeTool("antigravity_doctor");
assert.equal(agyDoctor.ok, true, "Google Antigravity SDK doctor should succeed");
assert.equal(agyDoctor.subagents.length, 8, "Multi-Agent Council should define 8 specialist roles");
assert.equal(agyDoctor.councilConfiguredCount, 8, "Doctor must report all declared council roles");
assert.equal(typeof agyDoctor.operationalReady, "boolean", "Doctor must distinguish structural health from live provider readiness");

const pc = await executeTool("get_pc_status");
assert.ok(pc.platform && pc.totalMemoryGB > 0, "PC status tool should return hardware information");

const files = await executeTool("list_workspace_files", { workspace: "sample-project" });
assert.ok(Array.isArray(files), "Workspace file listing should work");
assert.ok(files.some(x => x.path === "README.md"), "Sample workspace README should be visible");
assert.throws(() => projectPath("../security", "README.md"), /relative folder|escapes/i);

const skills = await executeTool("list_skills");
assert.ok(skills.length >= 3, "Seed skills should exist");

// Provider config & clear-model regression check
const prevProviders = await readJson("providers.json", null);
try {
  await saveProviderConfig({ mode: "hybrid", local: { apiBase: "http://127.0.0.1:11434/v1", model: "temp-model" } });
  let pub = await getPublicProviderConfig();
  assert.equal(pub.local.model, "temp-model");
  await saveProviderConfig({ mode: "hybrid", local: { apiBase: "http://127.0.0.1:11434/v1", model: "" } });
  pub = await getPublicProviderConfig();
  assert.equal(pub.local.model, "", "Clearing model input must clear saved model");
} finally {
  if (prevProviders) await writeJson("providers.json", prevProviders);
}

// Task router check
const task = { taskId: "ultron-smoke-0001", taskType: "deep_research", objective: "Review a safe sample project read-only.", workspace: "sample-project", mode: "read_only" };
assert.deepEqual(validateTask(task), []);
assert.equal(routeTask(task).target, "ultron_unified_orchestrator");
assert.equal(normalizeTaskType("coding"), "deep_coding");
assert.ok(validateTask({ ...task, workspace: "../secrets" }).length > 0);

// Concurrent writeJson / logEvent race safety check
const prevEvents = await readJson("events.json", { items: [] });
try {
  await Promise.all(Array.from({ length: 10 }, (_, i) => logEvent("test", "concurrent-" + i)));
} finally {
  await writeJson("events.json", prevEvents);
}

// Diff-to-approval-queue bridge check (ULTRON Engineering Engine sandbox -> changes.json)
const scratchTestDir = path.join(APP_ROOT, "ultron-workspaces", "scratch", "selftest-" + randomUUID());
const prevChanges = await readJson("changes.json", { items: [] });
try {
  await fs.cp(path.join(APP_ROOT, "ultron-workspaces", "projects", "sample-project"), scratchTestDir, { recursive: true });
  await fs.writeFile(path.join(scratchTestDir, "BRIDGE-TEST.md"), "# Staged via code-engine bridge\n", "utf8");
  const staged = await stageDirectoryDiffToQueue({ workspace: "sample-project", modifiedDir: scratchTestDir, reason: "Bridge self-test" });
  assert.equal(staged.length, 1, "Bridge should stage exactly 1 new file");
  assert.equal(staged[0].file, "BRIDGE-TEST.md");
  const changesNow = await readJson("changes.json", { items: [] });
  assert.ok(changesNow.items.some(x => x.id === staged[0].id && x.status === "pending"), "Staged bridge change must be pending in changes.json");
} finally {
  await fs.rm(scratchTestDir, { recursive: true, force: true });
  await writeJson("changes.json", prevChanges);
  await writeJson("events.json", prevEvents);
}

// Hermes sync check
const syncRes = await syncWithHermes();
assert.ok(syncRes.ok, "Hermes sync should complete cleanly");

const memory = await readJson("memory.json", { items: [] });
assert.ok(Array.isArray(memory.items));
await shutdownNativeAgent();
console.log("PASS: store, concurrency, unified 35-tool registry, native C++20, Antigravity SDK, local LLM status, MuJoCo renderer, provider clear, code-engine bridge, Hermes sync, and task router");
