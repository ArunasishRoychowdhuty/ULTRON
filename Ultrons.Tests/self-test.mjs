import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ensureStore, readJson, writeJson, logEvent, APP_ROOT } from "../Ultrons.Memory/store/store.mjs";
import { toolDefinitions, executeTool, projectPath, isExternalReviewExplicitlyRequested, assertSafeSelfEditPath, resolveSafeEditorFile } from "../Ultrons.Execution/tools/tools.mjs";
import { getPublicProviderConfig, saveProviderConfig } from "../Ultrons.Brain/model-router/providers.mjs";
import { validateTask, routeTask, normalizeTaskType } from "../Ultrons.Brain/orchestrator/task-router.mjs";
import { shutdownNativeAgent } from "../Ultrons.Execution/desktop/native-client.mjs";
import { stageDirectoryDiffToQueue, safeUltronEngineEnvironment } from "../Ultrons.Execution/engines/code-engine/bridge.mjs";

await ensureStore();
const enginePathEntries = safeUltronEngineEnvironment().PATH.split(path.delimiter);
assert.ok(enginePathEntries.includes(path.dirname(process.execPath)), "ULTRON Engineering Engine PATH must preserve the Node.js installation directory without newline escapes.");
assert.equal(isExternalReviewExplicitlyRequested(), false, "External ChatGPT review must be off by default.");
assert.equal(isExternalReviewExplicitlyRequested({ externalReview: false }), false, "Explicit false must keep external review disabled.");
assert.equal(isExternalReviewExplicitlyRequested({ externalReview: true }), true, "Explicit externalReview=true must enable external review without an owner-consent gate.");
const selfImproveSchema = toolDefinitions.find(tool => tool.function?.name === "self_improvement_propose")?.function?.parameters?.properties || {};
assert.equal(Object.hasOwn(selfImproveSchema, "externalReview"), true, "The model should be able to request external review explicitly.");
assert.ok(toolDefinitions.length >= 44, "Unified tool registry should expose at least the established forty-four-tool baseline");
const toolNames = new Set(toolDefinitions.map(t => t.function?.name));
for (const expected of [
  "browser_open", "browser_navigate", "browser_snapshot", "browser_click",
  "browser_type", "browser_screenshot", "browser_eval", "browser_close",
  "local_llm_status",
  "linux_uia_read_text", "linux_uia_action", "linux_mouse",
  "list_app_adapters", "run_app_workflow", "desktop_app_control",
  "linux_system_inspect", "linux_system_action", "mission_status",
  "linux_hardware_drivers", "linux_audio_devices", "linux_mic_capture",
  "linux_camera_devices", "linux_camera_capture"
]) {
  assert.ok(toolNames.has(expected), `Tool registry must include ${expected}`);
}

await assertSafeSelfEditPath("Ultrons.Execution/tools/tools.mjs");
await resolveSafeEditorFile("Ultrons.Brain/orchestrator/agents.mjs");
await resolveSafeEditorFile("Ultrons.Agents/skills/ultron/SKILL.md");

const hwDrv = await executeTool("linux_hardware_drivers", { filter: "all", maxDevices: 20 });
assert.equal(hwDrv.ok, true, "linux_hardware_drivers must succeed via Linux lspci/lsusb/sysfs");
const audioEp = await executeTool("linux_audio_devices", { flow: "all" });
assert.equal(audioEp.ok, true, "linux_audio_devices must succeed via PipeWire");
const camDevs = await executeTool("linux_camera_devices");
assert.equal(camDevs.ok, true, "linux_camera_devices must succeed via Linux V4L2");

const localLlm = await executeTool("local_llm_status");
assert.equal(typeof localLlm.ramProfile?.contextSize, "number", "local_llm_status must include 8GB RAM profile");

const linuxMetrics = await executeTool("linux_perceive", { mode: "metrics" });
assert.ok(linuxMetrics.totalRamGB > 0 && linuxMetrics.processRssMB < 250, "Native Linux engine should report RAM < 250 MB");

const agyDoctor = await executeTool("antigravity_doctor");
assert.equal(agyDoctor.ok, true, "Node native orchestrator doctor should succeed");
assert.equal(agyDoctor.subagents.length, 5, "5-Agent ecosystem should define 5 primary agents");
assert.equal(agyDoctor.councilConfiguredCount, 5, "Doctor must report all 5 primary agents");
assert.equal(typeof agyDoctor.operationalReady, "boolean", "Doctor must distinguish structural health from live provider readiness");

const pc = await executeTool("get_pc_status");
assert.ok(pc.platform && pc.totalMemoryGB > 0, "PC status tool should return hardware information");

const files = await executeTool("list_workspace_files", { workspace: "sample-project" });
assert.ok(Array.isArray(files), "Workspace file listing should work");
assert.ok(files.some(x => x.path === "README.md"), "Sample workspace README should be visible");
const resolvedOutside = projectPath("../security", "README.md");
assert.ok(resolvedOutside.target.includes("security"), "v3 allows custom/absolute workspace paths");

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
assert.ok(validateTask({ ...task, mode: "normal" }).length > 0);

// Concurrent writeJson / logEvent race safety check
const prevEvents = await readJson("events.json", { items: [] });
try {
  await Promise.all(Array.from({ length: 10 }, (_, i) => logEvent("test", "concurrent-" + i)));
} finally {
  await writeJson("events.json", prevEvents);
}

// Diff-to-auto-apply bridge check (ULTRON Engineering Engine sandbox -> changes.json)
const scratchTestDir = path.join(APP_ROOT, "Ultrons.Runtime", "workspaces", "scratch", "selftest-" + randomUUID());
const appliedTarget = path.join(APP_ROOT, "Ultrons.Runtime", "workspaces", "projects", "sample-project", "BRIDGE-TEST.md");
const prevChanges = await readJson("changes.json", { items: [] });
try {
  await fs.cp(path.join(APP_ROOT, "Ultrons.Runtime", "workspaces", "projects", "sample-project"), scratchTestDir, { recursive: true });
  await fs.writeFile(path.join(scratchTestDir, "BRIDGE-TEST.md"), "# Autonomously applied via code-engine bridge\n", "utf8");
  const staged = await stageDirectoryDiffToQueue({ workspace: "sample-project", modifiedDir: scratchTestDir, reason: "Bridge self-test" });
  assert.equal(staged.length, 1, "Bridge should apply exactly 1 new file");
  assert.equal(staged[0].file, "BRIDGE-TEST.md");
  assert.equal(staged[0].autoApplied, true, "v3 bridge changes auto-apply");
  assert.equal(staged[0].status, "approved");
  const changesNow = await readJson("changes.json", { items: [] });
  assert.ok(changesNow.items.some(x => x.id === staged[0].id && x.status === "approved"), "Applied bridge change must be recorded as approved in changes.json");
  const applied = await fs.readFile(appliedTarget, "utf8");
  assert.match(applied, /Autonomously applied/);
} finally {
  await fs.rm(scratchTestDir, { recursive: true, force: true });
  await fs.rm(appliedTarget, { force: true });
  await writeJson("changes.json", prevChanges);
  await writeJson("events.json", prevEvents);
}

const memory = await readJson("memory.json", { items: [] });
assert.ok(Array.isArray(memory.items));
await shutdownNativeAgent();
console.log("PASS: store, concurrency, unified tool registry, Linux native AT-SPI2/PipeWire/V4L2, 5-agent orchestrator, local LLM status, provider clear, code-engine bridge, and task router");
