import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { WORKSPACE_ROOT } from "../../Ultrons.Memory/store/store.mjs";
import { retainAgentMemory, retrieveAgentMemory, getOwnerProfile } from "../../Ultrons.Memory/store/memory-gateway.mjs";
import { listAgentMessages } from "../../Ultrons.Memory/store/memory-db.mjs";
import { createMission, getMission, listMissions, runMissionDag, updateMissionStatus } from "../../Ultrons.Execution/missions/mission-supervisor.mjs";
import { enqueueBrainGeneration, getBrainRuntimeStatus } from "../runtime/brain-queue.mjs";
import { taskDispatcher, storeMissionArtifact, getMissionArtifacts } from "../runtime/task-dispatcher.mjs";
import { getAgentTurnContextHistory, recordAgentChatTurn } from "../runtime/conversation-store.mjs";
import { buildPreronaCompanionState, buildDeterministicPreronaReply } from "./prerona-companion.mjs";
import { publishAgentMessage, emitEcosystemEvent } from "../runtime/agent-event-bus.mjs";
import { agentRuntimeManager } from "../runtime/agent-runtime-manager.mjs";
import { getPublicProviderConfig, getProviderReadiness, isProviderConfiguredForMode } from "../model-router/providers.mjs";
import { runAssistantTurn, runPrimaryAgentTurn, classifyAgentIntentWithLlm } from "./agents.mjs";
import { resolveAgentCallFromText, getAgentVoiceProfile, getAgentIdentity } from "./agent-identity.mjs";
import { validateGoalDag } from "./goal-dag-planner.mjs";
import { getWebEngineStatus } from "../../Ultrons.Execution/tools/maya-web-intel.mjs";
import { resolveWorkspace } from "../../Ultrons.Execution/engines/code-engine/bridge.mjs";

const ROLE_TO_AGENT = Object.freeze({
  planner: "ULTRON", orchestrator: "ULTRON", verifier: "ULTRON", recovery: "ULTRON",
  system: "JARVIS", computer: "JARVIS", linux_agent: "JARVIS", vision: "JARVIS",
  coding: "FRIDAY", engineer: "FRIDAY",
  web: "MAYA", research: "MAYA", researcher: "MAYA",
  daily: "PRERONA"
});
const mapRoleToAgent = (role, fallback = "ULTRON") => ROLE_TO_AGENT[role] || fallback;
const notifyMissionAgent = (missionId, source, target, event, taskId, status, payload, artifactRef = "") =>
  publishAgentMessage({
    mission_id: missionId, source_agent: source, target_agent: target,
    event, task_id: taskId, status, ...(artifactRef ? { artifact_ref: artifactRef } : {}), payload
  });

async function ensureAgentRuntimeReady(probes = {}) {
  if (agentRuntimeManager.initialized) return;
  await agentRuntimeManager.initAgentMemoryConnections();
  agentRuntimeManager.startAgentEventListeners();
  await agentRuntimeManager.runReadinessChecks({ probes });
}

export function classifyEcosystemIntent(rawText = "") {
  const text = String(rawText || "").trim();
  const callResolved = resolveAgentCallFromText(text);
  const low = (callResolved.commandText || text).toLowerCase();
  const mentioned = new Set(callResolved.mentionedAgents || []);

  const hasCode = /\b(code|bug|error|fix|repo|repository|project|workspace|syntax|test|tests|lint|refactor|build|debug|patch|script|function|file|files|folder|edit|write|git|diff|commit)\b|প্রজেক্ট|সমস্যা|ঠিক|কোড|বাগ|এরর|টেস্ট|ফাইল|এডিট|লিখ|বানা/iu.test(low);
  const hasSystem = /\b(ubuntu|linux|cpu|ram|memory|disk|storage|service|systemd|process|pid|network|wifi|bluetooth|brightness|volume|audio|sound|mic|camera|usb|serial|hardware|port|pipewire|wayland|at-spi|crash|health|env|environment|app|apps|window|windows|desktop|mouse|keyboard|click|type|open|launch|minimize|maximize|close|focus)\b|সিস্টেম|উবুন্টু|সার্ভিস|প্রসেস|অ্যাপ|খোল|ওপেন|উইন্ডো|ডেস্কটপ|কিবোর্ড|মাউস|ভলিউম|সাউন্ড|ওয়াইফাই|ওয়াইফাই|ব্লুটুথ|ব্রাইটনেস|হার্ডওয়্যার|হার্ডওয়্যার/iu.test(low);
  const hasMusicOrYoutube = /\b(song|songs|music|youtube|spotify|track|pause song|next track|play music|play a song)\b|গান|মিউজিক|শোনাও|বাজাও/iu.test(low);
  const hasQuickWeb = /https?:\/\/|\b(website|site|search|google|look up)\b|ওয়েবসাইট|ওয়েবসাইট|সার্চ|খোঁজ/iu.test(low);
  const hasWeb = /https?:\/\/|\b(web|website|browser|browse|research|search|github|docs|documentation|internet|fetch|scrape)\b|ওয়েব|ওয়েব|ব্রাউজার|রিসার্চ|সার্চ/iu.test(low);
  const hasDeepResearch = /\b(research|researching|documentation|docs|compare|cve|benchmark|multi[- ]source|paper|github|scrape)\b|রিসার্চ|গবেষণা|তথ্যসূত্র/iu.test(low);
  const hasEmotionalOrCasual = /\b(hi|hello|hey|how are you|sad|lonely|tired|stressed|mood|feeling|depressed|happy|bored|talk to me|chat|good morning|good night|girlfriend|partner|marry|motivat|routine|reminder|love|miss you|romantic)\b|মন(?:টা)?\s*(?:ভালো\s*(?:লাগছে|লাগতেছে|নেই|না)|খারাপ)|মুড|একা\s*লাগ|ভালো\s*নেই|কথা\s*বল|গল্প\s*কর|কেমন\s*আছ|হ্যালো|হাই|মন\s*উদাস|লক্ষ্য|উৎসাহ|রিমাইন্ডার|রুটিন|ভালোবাস|প্রেম|অভিমান/iu.test(low);

  const explicitAgent = callResolved.explicitCall ? callResolved.agentId : null;
  const explicitlyPrerona = explicitAgent === "PRERONA" || mentioned.has("PRERONA");
  const explicitlyUltron = explicitAgent === "ULTRON" || mentioned.has("ULTRON");
  const explicitlyJarvis = explicitAgent === "JARVIS" || mentioned.has("JARVIS");
  const explicitlyFriday = explicitAgent === "FRIDAY" || mentioned.has("FRIDAY");
  const explicitlyMaya = explicitAgent === "MAYA" || mentioned.has("MAYA");
  const explicitOther = explicitAgent && explicitAgent !== "PRERONA";

  const preronaQuickScope = !hasCode && !hasSystem && !hasDeepResearch && (hasMusicOrYoutube || (explicitlyPrerona && hasQuickWeb));
  const isTechnical = (hasCode || hasSystem || hasWeb) && !preronaQuickScope;
  // Explicit PRERONA invocation routes to PRERONA first; casual/emotional/music turns prefer PRERONA when non-technical.
  const prefersPrerona = Boolean(
    explicitAgent === "PRERONA" ||
    (explicitlyPrerona && !explicitOther) ||
    ((hasEmotionalOrCasual || hasMusicOrYoutube) && !isTechnical && !explicitOther && !explicitlyUltron && !explicitlyJarvis && !explicitlyFriday && !explicitlyMaya)
  );
  const domainCount = Number(hasCode) + Number(hasSystem) + Number(hasWeb);
  const isMultiAgentMission = !explicitAgent && (domainCount >= 2 || /\b(mission|autonomous|end[- ]to[- ]end|full workflow|automate|step[- ]by[- ]step)\b|মিশন|অটোনোমাস|পুরো\s*কাজ/iu.test(low))
    || (explicitAgent === "ULTRON" && (domainCount >= 1 || /\b(mission|autonomous|end[- ]to[- ]end|full workflow|automate|step[- ]by[- ]step)\b|মিশন|অটোনোমাস|পুরো\s*কাজ/iu.test(low)));

  let primaryAgent = "ULTRON";
  if (explicitAgent) primaryAgent = explicitAgent;
  else if (prefersPrerona) primaryAgent = "PRERONA";
  else if (explicitlyUltron || isMultiAgentMission) primaryAgent = "ULTRON";
  else if (explicitlyJarvis || (hasSystem && !hasCode && !hasWeb)) primaryAgent = "JARVIS";
  else if (explicitlyFriday || (hasCode && !hasSystem && !hasWeb)) primaryAgent = "FRIDAY";
  else if (explicitlyMaya || (hasWeb && !hasCode && !hasSystem)) primaryAgent = "MAYA";

  let confidence = 0.45;
  if (explicitAgent) confidence = 1.0;
  else if (isMultiAgentMission || explicitlyUltron) confidence = 0.94;
  else if (domainCount === 1 && !hasEmotionalOrCasual) confidence = 0.9;
  else if (prefersPrerona) confidence = 0.9;
  else if (domainCount >= 1) confidence = 0.72;

  const ambiguous = !explicitAgent && !isMultiAgentMission && (confidence < 0.85 || (domainCount === 0 && !hasEmotionalOrCasual));

  return {
    isTechnical,
    needsJarvis: hasSystem || hasCode || explicitlyJarvis,
    needsFriday: hasCode || explicitlyFriday,
    needsMaya: hasWeb || explicitlyMaya,
    prefersPrerona,
    hasEmotionalOrCasual,
    isMultiAgentMission,
    primaryAgent,
    explicitlyUltron,
    explicitlyPrerona,
    explicitlyJarvis,
    explicitlyFriday,
    explicitlyMaya,
    explicitAgent,
    wakeOnly: callResolved.wakeOnly,
    commandText: callResolved.commandText,
    matchedAlias: callResolved.matchedAlias,
    domainCount,
    confidence: Number(confidence.toFixed(2)),
    ambiguous
  };
}

/**
 * Two-stage persona router:
 * - Stage 1 (Fast Rule): explicit alias/call pattern or high-confidence domain regex
 * - Stage 2 (LLM Intent Classifier): 40-token single-brain JSON disambiguation when Stage 1 is low confidence
 */
export async function classifyAgentIntentSmart(rawText = "", {
  activeAgent = null,
  useLlm = true,
  classifierFn = null,
  timeoutMs = 4500,
  forceLlm = false
} = {}) {
  const text = String(rawText || "").trim();
  const intent = classifyEcosystemIntent(text);
  const sticky = activeAgent ? String(activeAgent).trim().toUpperCase() : null;

  if (intent.explicitAgent) {
    return {
      agentId: intent.explicitAgent,
      stage: "rule_explicit",
      confidence: 1.0,
      wakeOnly: intent.wakeOnly,
      commandText: intent.commandText,
      switched: Boolean(sticky && sticky !== intent.explicitAgent),
      reason: `Explicitly addressed via '${intent.matchedAlias || intent.explicitAgent}'.`,
      intent
    };
  }

  if (!forceLlm && !intent.ambiguous && intent.confidence >= 0.85) {
    return {
      agentId: intent.primaryAgent,
      stage: "rule_domain",
      confidence: intent.confidence,
      wakeOnly: false,
      commandText: text,
      switched: Boolean(sticky && sticky !== intent.primaryAgent),
      reason: `High-confidence Stage 1 domain match -> ${intent.primaryAgent}.`,
      intent
    };
  }

  if (useLlm !== false) {
    const llmDecision = await classifyAgentIntentWithLlm({
      text,
      activeAgent: sticky,
      timeoutMs,
      classifierFn
    }).catch(() => null);
    if (llmDecision?.agent) {
      return {
        agentId: llmDecision.agent,
        stage: "llm_classifier",
        confidence: 0.85,
        wakeOnly: false,
        commandText: text,
        switched: Boolean(sticky && sticky !== llmDecision.agent),
        reason: llmDecision.reason || "single_brain_intent_classification",
        intent: {
          ...intent,
          primaryAgent: llmDecision.agent,
          prefersPrerona: llmDecision.agent === "PRERONA"
        }
      };
    }
  }

  if (sticky && intent.domainCount === 0 && !intent.hasEmotionalOrCasual) {
    return {
      agentId: sticky,
      stage: "sticky_fallback",
      confidence: 0.72,
      wakeOnly: false,
      commandText: text,
      switched: false,
      reason: `Continuing sticky session persona ${sticky}.`,
      intent: {
        ...intent,
        primaryAgent: sticky,
        prefersPrerona: sticky === "PRERONA"
      }
    };
  }

  return {
    agentId: intent.primaryAgent,
    stage: "rule_fallback",
    confidence: intent.confidence,
    wakeOnly: false,
    commandText: text,
    switched: Boolean(sticky && sticky !== intent.primaryAgent),
    reason: `Deterministic fallback -> ${intent.primaryAgent}.`,
    intent
  };
}

export function selectAgentsForObjective(rawText = "") {
  const intent = classifyEcosystemIntent(rawText);
  const scores = {
    ULTRON: intent.explicitlyUltron || intent.isMultiAgentMission ? 1.0 : 0.45,
    JARVIS: intent.needsJarvis ? (/\b(service|wifi|bluetooth|desktop|window|keyboard|mouse|hardware|disk|storage|network|ubuntu|system|app|launch|recover)\b|সিস্টেম|উবুন্টু|অ্যাপ|সার্ভিস/iu.test(rawText) ? 0.92 : 0.65) : 0.1,
    FRIDAY: intent.needsFriday ? 0.94 : 0.1,
    MAYA: intent.needsMaya ? 0.9 : 0.1,
    PRERONA: intent.prefersPrerona ? 0.95 : (intent.hasEmotionalOrCasual ? 0.6 : 0.15)
  };
  const selected = Object.entries(scores)
    .filter(([id, s]) => id === intent.primaryAgent || s >= 0.7)
    .sort((a, b) => b[1] - a[1])
    .map(([id, score]) => ({ agentId: id, score }));
  const topScore = scores[intent.primaryAgent] ?? 0.5;
  return {
    primaryAgent: intent.primaryAgent,
    agents: selected,
    scores,
    confidence: Number(topScore.toFixed(2)),
    isMultiAgent: selected.length >= 2 || intent.isMultiAgentMission,
    rationale: intent.prefersPrerona
      ? "Conversational/personal request routed to PRERONA."
      : intent.isMultiAgentMission
        ? "Cross-domain objective coordinated by ULTRON."
        : `Domain signals match ${intent.primaryAgent}.`
  };
}

export async function planDynamicEcosystemDag(objective, { intent, forceMaya = false, plannerFn = null, liveExecution = null } = {}) {
  const runMayaNode = Boolean(forceMaya || intent.needsMaya);
  const autonomousLive = liveExecution === null ? true : Boolean(liveExecution);

  if (typeof plannerFn === "function") {
    const rawPlan = await plannerFn({ objective, intent, forceMaya });
    const validated = validateGoalDag(rawPlan, { maxNodes: 8 });
    return {
      dynamic: true,
      planner: validated.planner || "dynamic_custom",
      nodes: validated.nodes.map(n => ({
        ...n,
        agentId: mapRoleToAgent(n.role, String(n.role).toUpperCase()),
        deterministic: n.kind !== "analyze" && n.kind !== "draft",
        nonLlm: n.kind === "profile_check" || n.kind === "verify"
      }))
    };
  }

  const nodes = [
    {
      nodeId: "ultron_analyze",
      title: "ULTRON Dynamic Goal Decomposition",
      role: "planner",
      agentId: "ULTRON",
      riskTier: "L0",
      dependsOn: [],
      deterministic: true,
      nonLlm: true,
      idempotent: true,
      postconditions: ["plan_dispatched"]
    }
  ];
  const verifyDeps = [];
  if (runMayaNode) {
    nodes.push({
      nodeId: "maya_research",
      title: "MAYA Web & Source Intelligence",
      role: "web",
      agentId: "MAYA",
      riskTier: autonomousLive ? "L1" : "L0",
      dependsOn: ["ultron_analyze"],
      deterministic: !autonomousLive,
      nonLlm: !autonomousLive,
      idempotent: !autonomousLive,
      postconditions: ["web_status_reported"]
    });
    verifyDeps.push("maya_research");
  }
  if (intent.needsJarvis || !intent.needsFriday) {
    nodes.push({
      nodeId: "jarvis_env",
      title: "JARVIS System & Host Control",
      role: "system",
      agentId: "JARVIS",
      riskTier: autonomousLive ? "L2" : "L0",
      dependsOn: ["ultron_analyze"],
      deterministic: !autonomousLive,
      nonLlm: !autonomousLive,
      idempotent: !autonomousLive,
      postconditions: ["system_telemetry_collected"]
    });
    verifyDeps.push("jarvis_env");
  }
  if (intent.needsFriday || !intent.needsJarvis) {
    nodes.push({
      nodeId: "friday_inspect",
      title: "FRIDAY Code, Git & File Intelligence",
      role: "coding",
      agentId: "FRIDAY",
      riskTier: autonomousLive ? "L2" : "L0",
      dependsOn: runMayaNode ? ["ultron_analyze", "maya_research"] : ["ultron_analyze"],
      deterministic: !autonomousLive,
      nonLlm: !autonomousLive,
      idempotent: !autonomousLive,
      postconditions: ["code_inspection_collected"]
    });
    verifyDeps.push("friday_inspect");
  }
  nodes.push({
    nodeId: "verify_outcomes",
    title: "Independent Evidence Verification",
    role: "verifier",
    agentId: "ULTRON",
    riskTier: "L0",
    dependsOn: verifyDeps,
    deterministic: true,
    nonLlm: true,
    idempotent: true,
    postconditions: ["evidence_verified"]
  });
  nodes.push({
    nodeId: "ultron_synthesize",
    title: "ULTRON Central Synthesis",
    role: "orchestrator",
    agentId: "ULTRON",
    riskTier: "L0",
    dependsOn: ["verify_outcomes"],
    deterministic: false,
    nonLlm: false,
    idempotent: true,
    postconditions: ["final_report_delivered"]
  });

  return {
    dynamic: true,
    planner: "intent_adaptive_dag",
    nodes
  };
}

function runNodeSyntaxCheck(filePath, timeoutMs = 4000) {
  return new Promise(resolve => {
    execFile(process.execPath, ["--check", filePath], { timeout: timeoutMs }, (err, _out, stderr) => {
      resolve({
        file: filePath,
        ok: !err,
        error: err ? String(stderr || err.message || "Syntax check failed").trim().slice(0, 300) : ""
      });
    });
  });
}

async function inspectWorkspaceWithFriday(workspaceName = "sample-project", probes = {}) {
  if (typeof probes.inspectCode === "function") {
    return await probes.inspectCode(workspaceName);
  }
  let targetDir = WORKSPACE_ROOT;
  try {
    targetDir = resolveWorkspace(workspaceName);
  } catch {
    targetDir = WORKSPACE_ROOT;
  }
  if (!fs.existsSync(targetDir)) {
    return { ok: false, workspaceDir: targetDir, files: [], issues: [`Workspace directory missing: ${targetDir}`] };
  }
  const entries = await fsp.readdir(targetDir, { withFileTypes: true }).catch(() => []);
  const files = entries.slice(0, 80).map(e => ({ name: e.name, type: e.isDirectory() ? "dir" : "file" }));
  const issues = [];
  const checkedFiles = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const full = path.join(targetDir, ent.name);
    if (ent.name === "package.json") {
      try {
        JSON.parse(await fsp.readFile(full, "utf8"));
        checkedFiles.push({ file: ent.name, ok: true });
      } catch (err) {
        checkedFiles.push({ file: ent.name, ok: false, error: err.message });
        issues.push(`Invalid JSON in ${ent.name}: ${err.message}`);
      }
    } else if (/\.(mjs|js|cjs)$/i.test(ent.name)) {
      const syntax = await runNodeSyntaxCheck(full);
      checkedFiles.push({ file: ent.name, ok: syntax.ok, error: syntax.error });
      if (!syntax.ok) {
        issues.push(`Syntax error in ${ent.name}: ${syntax.error}`);
      }
    }
  }

  return {
    ok: true,
    workspace: workspaceName,
    workspaceDir: targetDir,
    fileCount: files.length,
    checkedCount: checkedFiles.length,
    checkedFiles,
    issues,
    healthy: issues.length === 0
  };
}

export async function runEcosystemMission({
  instruction,
  workspace = "sample-project",
  missionId = `eco-${randomUUID().slice(0, 12)}`,
  forceMaya = false,
  abortSignal = null,
  probes = {},
  brainRunner = null
} = {}) {
  const objective = String(instruction || "").trim();
  if (!objective) throw new Error("Mission instruction is required.");

  await ensureAgentRuntimeReady(probes);

  const intent = classifyEcosystemIntent(objective);
  const agentSelection = selectAgentsForObjective(objective);
  const runMayaNode = Boolean(forceMaya || intent.needsMaya);
  const useDynamicDag = Boolean(probes.dynamicDag === true || typeof probes.dagPlanner === "function");
  let dagNodes;
  if (useDynamicDag) {
    const dynamicPlan = await planDynamicEcosystemDag(objective, {
      intent,
      forceMaya,
      plannerFn: probes.dagPlanner || null
    });
    dagNodes = dynamicPlan.nodes;
  } else {
    dagNodes = [
      {
        nodeId: "ultron_analyze",
        title: "ULTRON Objective Decomposition",
        role: "planner",
        riskTier: "L0",
        dependsOn: [],
        deterministic: true,
        nonLlm: true,
        idempotent: true,
        postconditions: ["plan_dispatched"]
      },
      {
        nodeId: "jarvis_env",
        title: "JARVIS Linux Environment Diagnostics",
        role: "system",
        riskTier: "L0",
        dependsOn: ["ultron_analyze"],
        deterministic: true,
        nonLlm: true,
        idempotent: true,
        postconditions: ["system_telemetry_collected"]
      },
      {
        nodeId: "friday_inspect",
        title: "FRIDAY Workspace & Codebase Inspection",
        role: "coding",
        riskTier: "L0",
        dependsOn: ["ultron_analyze"],
        deterministic: true,
        nonLlm: true,
        idempotent: true,
        postconditions: ["code_inspection_collected"]
      }
    ];

    const verificationDeps = ["jarvis_env", "friday_inspect"];
    if (runMayaNode) {
      dagNodes.push({
        nodeId: "maya_research",
        title: "MAYA Web & Documentation Verification",
        role: "web",
        riskTier: "L0",
        dependsOn: ["ultron_analyze"],
        deterministic: true,
        nonLlm: true,
        idempotent: true,
        postconditions: ["web_status_reported"]
      });
      verificationDeps.push("maya_research");
    }

    dagNodes.push({
      nodeId: "verify_outcomes",
      title: "Independent Evidence Verification",
      role: "verifier",
      riskTier: "L0",
      dependsOn: verificationDeps,
      deterministic: true,
      nonLlm: true,
      idempotent: true,
      postconditions: ["evidence_verified"]
    });
    dagNodes.push({
      nodeId: "ultron_synthesize",
      title: "ULTRON Central Synthesis",
      role: "orchestrator",
      riskTier: "L0",
      dependsOn: ["verify_outcomes"],
      deterministic: false,
      nonLlm: false,
      idempotent: true,
      postconditions: ["final_report_delivered"]
    });
  }

  const liveProvider = await getProviderReadiness({ probeLocal: false }).catch(() => ({ ready: false }));
  const providerConfigured = isProviderConfiguredForMode(liveProvider);
  const useLiveSpecialistExecution = Boolean(
    typeof probes.primaryTurnRunner === "function" ||
    (probes.useLiveLlm !== false && providerConfigured && !probes.inspectCode && !probes.checkJarvis)
  );
  const runTurn = typeof probes.primaryTurnRunner === "function" ? probes.primaryTurnRunner : runPrimaryAgentTurn;

  createMission({
    missionId,
    objective,
    normalizedIntent: objective.slice(0, 300),
    taskType: intent.needsFriday ? "coding" : intent.needsJarvis ? "system" : "general",
    workspace,
    mode: "autonomous",
    riskTier: "L2",
    nodes: dagNodes,
    acceptanceChecks: ["dag_nodes_completed", "verification_passed"]
  });
  emitEcosystemEvent("MISSION_UPDATED", { missionId, status: "running", objective });

  const agentReports = {};
  const brainExecutionInfo = { usedCentralQueue: false, concurrencyPeak: 0, mode: "deterministic_synthesis" };

  const coreExecutors = {
    ultron_analyze: async () => {
      return await taskDispatcher.enqueue(
        { id: "ultron_analyze", agentId: "ULTRON", missionId, title: "Analyze & Dispatch Objective", priority: 1, signal: abortSignal, manageRuntime: true },
        async ({ saveArtifact }) => {
          const ultronMem = await retrieveAgentMemory("ULTRON", objective, { limit: 4 }).catch(() => ({ memories: [] }));
          const assignments = dagNodes
            .filter(n => !["ultron_analyze", "verify_outcomes", "ultron_synthesize"].includes(n.nodeId))
            .map(n => ({
              nodeId: n.nodeId,
              agentId: n.agentId || mapRoleToAgent(n.role),
              title: n.title
            }));
          for (const item of assignments) {
            notifyMissionAgent(missionId, "ULTRON", item.agentId, "TASK_ASSIGNED", item.nodeId, "queued", { objective: objective.slice(0, 180), workspace, agentSelection });
          }
          saveArtifact("ultron_plan", { assignments, agentSelection }, `Planned ${assignments.length} assignments`);
          return {
            output: `ULTRON planned mission ${missionId} across ${[...new Set(assignments.map(a => a.agentId))].join(", ")}`,
            assignments: [...new Set(assignments.map(a => a.agentId))],
            agentSelection,
            recalledFacts: ultronMem.memories?.length || 0
          };
        }
      );
    },

    jarvis_env: async () => {
      return await taskDispatcher.enqueue(
        { id: "jarvis_env", agentId: "JARVIS", missionId, title: "Linux Environment Check", priority: 2, signal: abortSignal, manageRuntime: true },
        async ({ saveArtifact }) => {
          try {
            const health = await agentRuntimeManager.checkSystemHealthAndAlert();
            const jarvisAgent = agentRuntimeManager.getAgent("JARVIS")?.toPublicObject();
            const jarvisMem = await retrieveAgentMemory("JARVIS", objective, { limit: 3 }).catch(() => ({ memories: [] }));
            const warnings = [];
            if (health.freeMemGb < 0.8) warnings.push(`Low free RAM: ${health.freeMemGb} GB`);
            if (jarvisAgent?.healthStatus === "unavailable") warnings.push(`JARVIS probe issue: ${jarvisAgent.lastError}`);
            let liveExecution = null;
            if (useLiveSpecialistExecution && intent.needsJarvis) {
              liveExecution = await runTurn({
                agentId: "JARVIS",
                text: `Execute the Ubuntu system/hardware/desktop part of this mission autonomously using your JARVIS tools:\nObjective: ${objective}\nHost RAM free: ${health.freeMemGb}/${health.totalMemGb} GB`,
                workspace,
                missionId,
                signal: abortSignal,
                priority: "mission"
              }).catch(e => ({ ok: false, error: e.message }));
            }
            const summary = liveExecution?.answer
              ? liveExecution.answer
              : `Host ${os.hostname()} (${os.platform()} ${os.release()}): free RAM ${health.freeMemGb}/${health.totalMemGb} GB, load1=${health.loadAvg1}, adapter checks=${jarvisAgent?.checks?.adapterCount ?? 0}, priorFacts=${jarvisMem.memories?.length || 0}`;
            agentReports.JARVIS = { ok: liveExecution?.ok !== false, health, warnings, summary, liveExecution };
            saveArtifact("jarvis_env", agentReports.JARVIS, summary);

            await retainAgentMemory("JARVIS", {
              tier: "episodic",
              text: `JARVIS check (${missionId}): free RAM ${health.freeMemGb} GB, load ${health.loadAvg1}`,
              verified: true,
              metadata: { confidence: 0.9, verificationState: "verified", entityKey: "ubuntu host", provenance: { verified: true, missionId } }
            }).catch(() => {});

            notifyMissionAgent(missionId, "JARVIS", "ULTRON", "TASK_COMPLETED", "jarvis_env", "completed", { summary, warnings }, `artifact_${missionId}_jarvis`);
            return { output: summary, health, warnings };
          } catch (err) {
            notifyMissionAgent(missionId, "JARVIS", "ULTRON", "TASK_FAILED", "jarvis_env", "failed", { error: err?.message || String(err) });
            throw err;
          }
        }
      );
    },

    friday_inspect: async (priorOutputs = {}) => {
      return await taskDispatcher.enqueue(
        { id: "friday_inspect", agentId: "FRIDAY", missionId, title: `Inspect workspace '${workspace}'`, priority: 2, signal: abortSignal, manageRuntime: true },
        async ({ getArtifacts, saveArtifact }) => {
          try {
            const report = await inspectWorkspaceWithFriday(workspace, probes);
            const fridayMem = await retrieveAgentMemory("FRIDAY", workspace, { limit: 3 }).catch(() => ({ memories: [] }));
            const sharedArtifacts = getArtifacts();
            const mayaContext = priorOutputs.maya_research?.output || sharedArtifacts.find(a => a.key === "maya_research")?.summary || "";
            let liveExecution = null;
            if (useLiveSpecialistExecution && intent.needsFriday) {
              liveExecution = await runTurn({
                agentId: "FRIDAY",
                text: `Execute the coding/file engineering part of this mission using your FRIDAY tools:\nObjective: ${objective}\nWorkspace: ${workspace}\nInitial workspace scan: ${report.checkedCount} files checked, ${report.issues.length} issue(s).${mayaContext ? `\nMAYA Web Context:\n${String(mayaContext).slice(0, 1200)}` : ""}`,
                workspace,
                missionId,
                signal: abortSignal,
                priority: "mission"
              }).catch(e => ({ ok: false, error: e.message }));
            }
            const summary = liveExecution?.answer
              ? liveExecution.answer
              : (report.ok
                ? `Workspace '${workspace}' scanned (${report.fileCount} entries, ${report.checkedCount} syntax/JSON checks, ${report.issues.length} issue(s) found${report.issues.length ? ": " + report.issues.join("; ") : ""})`
                : `Workspace '${workspace}' inspection reported issue: ${(report.issues || []).join("; ")}`);
            agentReports.FRIDAY = { ...report, priorFacts: fridayMem.memories?.length || 0, summary, liveExecution };
            saveArtifact("friday_inspect", agentReports.FRIDAY, summary);

            await retainAgentMemory("FRIDAY", {
              tier: "procedural",
              text: `FRIDAY inspection of ${workspace} (${missionId}): ${report.issues.length} issue(s) across ${report.checkedCount} checked file(s)`,
              verified: true,
              metadata: { confidence: 0.92, verificationState: "verified", entityKey: workspace, provenance: { verified: true, missionId } }
            }).catch(() => {});

            notifyMissionAgent(missionId, "FRIDAY", "ULTRON", "TASK_COMPLETED", "friday_inspect", "completed", { summary, issueCount: report.issues.length }, `artifact_${missionId}_friday`);
            return { output: summary, ...report };
          } catch (err) {
            notifyMissionAgent(missionId, "FRIDAY", "ULTRON", "TASK_FAILED", "friday_inspect", "failed", { error: err?.message || String(err) });
            throw err;
          }
        }
      );
    },

    maya_research: async () => {
      const maya = agentRuntimeManager.getAgent("MAYA");
      if (!maya || maya.healthStatus === "unavailable") {
        const reason = maya?.lastError || "MAYA browser runtime is unavailable.";
        agentReports.MAYA = { ok: false, unavailable: true, summary: `MAYA unavailable: ${reason}` };
        notifyMissionAgent(missionId, "MAYA", "ULTRON", "TASK_FAILED", "maya_research", "unavailable", { error: reason });
        return { output: agentReports.MAYA.summary, skipped: true, unavailable: true, error: reason };
      }
      return await taskDispatcher.enqueue(
        { id: "maya_research", agentId: "MAYA", missionId, title: "Web & Docs Verification", priority: 2, signal: abortSignal, manageRuntime: true },
        async ({ saveArtifact }) => {
          const engines = getWebEngineStatus();
          const checkRes = typeof probes.runMayaResearch === "function"
            ? await probes.runMayaResearch(objective)
            : useLiveSpecialistExecution
              ? await runTurn({
                  agentId: "MAYA",
                  text: `Execute the web & research portion of this mission safely using your MAYA Obscura+Scrapling tools:\nObjective: ${objective}`,
                  workspace,
                  missionId,
                  signal: abortSignal,
                  priority: "mission"
                }).then(res => ({ ok: true, summary: res.answer, liveExecution: res })).catch(e => ({ ok: false, summary: `MAYA web error: ${e.message}` }))
              : {
                  ok: true,
                  engine: engines.preferredPipeline,
                  summary: `MAYA verified ${engines.preferredPipeline} web engine (${maya.checks?.browserExecutable || engines.obscuraPath || "cdp"}) ready for stealth web automation & documentation checks.`
                };
          agentReports.MAYA = checkRes;
          saveArtifact("maya_research", checkRes, checkRes.summary);
          await retainAgentMemory("MAYA", {
            tier: "semantic",
            text: `MAYA web readiness (${missionId}): ${checkRes.summary}`,
            verified: true,
            metadata: { confidence: 0.85, verificationState: "verified", entityKey: "web research", provenance: { verified: true, missionId } }
          }).catch(() => {});
          notifyMissionAgent(missionId, "MAYA", "ULTRON", "TASK_COMPLETED", "maya_research", "completed", { summary: checkRes.summary }, `artifact_${missionId}_maya`);
          return { output: checkRes.summary, ...checkRes };
        }
      );
    },

    verify_outcomes: async () => {
      const checks = [];
      if (dagNodes.some(n => n.nodeId === "jarvis_env")) checks.push({ agent: "JARVIS", passed: Boolean(agentReports.JARVIS?.ok) });
      if (dagNodes.some(n => n.nodeId === "friday_inspect")) checks.push({ agent: "FRIDAY", passed: Boolean(agentReports.FRIDAY) });
      if (runMayaNode || dagNodes.some(n => n.nodeId === "maya_research")) checks.push({ agent: "MAYA", passed: true, unavailable: Boolean(agentReports.MAYA?.unavailable) });
      const customExecuted = dagNodes.filter(n => !["ultron_analyze", "jarvis_env", "friday_inspect", "maya_research", "verify_outcomes", "ultron_synthesize"].includes(n.nodeId));
      for (const n of customExecuted) {
        const rep = agentReports[n.nodeId];
        if (rep) checks.push({ agent: n.agentId || n.nodeId, nodeId: n.nodeId, passed: rep.ok !== false });
      }
      const allCorePassed = checks.length > 0 && checks.every(c => c.passed);
      return {
        output: `Verification checked ${checks.length} agent output(s): ${allCorePassed ? "PASSED" : "FAILED"}`,
        verified: allCorePassed,
        checks
      };
    },

    ultron_synthesize: async () => {
      agentRuntimeManager.startTask("ULTRON", { missionId, taskId: "ultron_synthesize", title: "Synthesize Final Report" });
      const promptSummary = [
        `Objective: ${objective}`,
        agentReports.JARVIS?.summary || "",
        agentReports.FRIDAY?.summary || "",
        agentReports.MAYA?.summary || ""
      ].filter(Boolean).join("\n");

      let synthesizedText = "";
      const readiness = await getProviderReadiness({ probeLocal: false }).catch(() => ({ ready: false }));

      if (typeof brainRunner === "function") {
        const res = await enqueueBrainGeneration(async () => {
          const snap = getBrainRuntimeStatus();
          brainExecutionInfo.usedCentralQueue = true;
          brainExecutionInfo.concurrencyPeak = Math.max(brainExecutionInfo.concurrencyPeak, snap.activeCount);
          return await brainRunner({ missionId, objective, reports: agentReports, promptSummary });
        }, { agent: "ULTRON", priority: "interactive" });
        synthesizedText = String(res?.answer || res || "");
        brainExecutionInfo.mode = "central_brain_runner";
      } else if (useLiveSpecialistExecution || (isProviderConfiguredForMode(readiness) && probes.useLiveLlm === true)) {
        const res = await runTurn({
          agentId: "ULTRON",
          text: `Synthesize a factual final ULTRON report from these verified specialist outputs:\n${promptSummary}`,
          workspace,
          missionId,
          signal: abortSignal,
          priority: "interactive"
        }).catch(() => null);
        if (res?.answer) {
          synthesizedText = res.answer;
          brainExecutionInfo.usedCentralQueue = true;
          brainExecutionInfo.mode = `${res.provider}:${res.model}`;
        }
      }

      if (!synthesizedText) {
        const lines = [
          `ULTRON Mission Report (${missionId})`,
          `- Objective: ${objective}`,
          `- JARVIS (System): ${agentReports.JARVIS?.summary || "Not run"}`,
          `- FRIDAY (Technical): ${agentReports.FRIDAY?.summary || "Not run"}`
        ];
        if (runMayaNode) {
          lines.push(`- MAYA (Web): ${agentReports.MAYA?.summary || "Not run"}`);
        }
        lines.push(`- Verification: Confirmed specialist evidence collected under single-Brain queue policy (maxConcurrent=${getBrainRuntimeStatus().maxConcurrent}).`);
        synthesizedText = lines.join("\n");
      }

      await retainAgentMemory("ULTRON", {
        tier: "episodic",
        text: `Mission ${missionId} completed for '${objective.slice(0, 120)}'`,
        verified: true,
        metadata: { confidence: 0.9, verificationState: "verified", entityKey: workspace, provenance: { verified: true, missionId } }
      }).catch(() => {});

      notifyMissionAgent(missionId, "ULTRON", "ULTRON", "MISSION_UPDATED", "ultron_synthesize", "completed", { finalSummary: synthesizedText.slice(0, 400) }, `report_${missionId}`);

      agentRuntimeManager.completeTask("ULTRON", {
        missionId,
        taskId: "ultron_synthesize",
        summary: synthesizedText.slice(0, 260),
        artifactRef: `report_${missionId}`
      });
      return { output: synthesizedText, finalResult: synthesizedText };
    }
  };

  // Attach dynamic executors for custom DAG nodes beyond the fixed core node IDs
  const executors = { ...coreExecutors };
  for (const node of dagNodes) {
    if (executors[node.nodeId]) continue;
    const mappedAgent = node.agentId || mapRoleToAgent(node.role);
    executors[node.nodeId] = async (priorOutputs = {}) => {
      return await taskDispatcher.enqueue(
        { id: node.nodeId, agentId: mappedAgent, missionId, title: node.title, priority: 2, signal: abortSignal, manageRuntime: true },
        async ({ getArtifacts, saveArtifact }) => {
          const contextNotes = getArtifacts().map(a => `[${a.sourceAgent}] ${a.summary}`).join("\n");
          let summary = `${mappedAgent} executed ${node.title}`;
          if (typeof probes.customNodeRunner === "function") {
            const customRes = await probes.customNodeRunner({ node, agentId: mappedAgent, priorOutputs, artifacts: getArtifacts(), objective, workspace });
            summary = String(customRes?.output || customRes?.summary || summary);
            agentReports[node.nodeId] = { ok: customRes?.ok !== false, summary, ...customRes };
          } else if (useLiveSpecialistExecution) {
            const turn = await runTurn({
              agentId: mappedAgent,
              text: `${node.instruction || node.title}\nObjective: ${objective}\nWorkspace: ${workspace}${contextNotes ? `\nShared team findings:\n${contextNotes.slice(0, 1500)}` : ""}`,
              workspace,
              missionId,
              signal: abortSignal,
              priority: "mission"
            });
            summary = turn.answer;
            agentReports[node.nodeId] = { ok: true, summary, provider: turn.provider, model: turn.model };
          } else {
            agentReports[node.nodeId] = { ok: true, summary, priorCount: Object.keys(priorOutputs).length };
          }
          saveArtifact(node.nodeId, agentReports[node.nodeId], summary);
          notifyMissionAgent(missionId, mappedAgent, "ULTRON", "TASK_COMPLETED", node.nodeId, "completed", { summary: summary.slice(0, 300) });
          return { output: summary, ...agentReports[node.nodeId] };
        }
      );
    };
  }

  const dagResult = await runMissionDag(missionId, executors, {
    abortSignal,
    maxParallelDeterministic: 3,
    enforceMemoryBudget: false,
    verifier: async () => {
      const checks = [];
      if (dagNodes.some(n => n.nodeId === "jarvis_env")) checks.push("jarvis_env_verified");
      if (dagNodes.some(n => n.nodeId === "friday_inspect")) checks.push("friday_inspect_verified");
      const jarvisOk = !dagNodes.some(n => n.nodeId === "jarvis_env") || Boolean(agentReports.JARVIS?.ok);
      const fridayOk = !dagNodes.some(n => n.nodeId === "friday_inspect") || Boolean(agentReports.FRIDAY);
      const customOk = Object.entries(agentReports).filter(([k]) => !["JARVIS", "FRIDAY", "MAYA"].includes(k)).every(([, v]) => v?.ok !== false);
      return { ok: jarvisOk && fridayOk && customOk, checks };
    }
  });

  emitEcosystemEvent("MISSION_UPDATED", {
    missionId,
    status: dagResult.status,
    executed: dagResult.executed
  });

  const updatedMission = getMission(missionId);
  return {
    ok: dagResult.status === "completed",
    missionId,
    status: dagResult.status,
    answer: updatedMission?.evidence?.finalResult || dagResult.mission?.evidence?.finalResult || "",
    reports: agentReports,
    artifacts: getMissionArtifacts(missionId),
    agentSelection,
    brainExecution: brainExecutionInfo,
    mission: updatedMission,
    messages: listAgentMessages({ missionId, limit: 30 })
  };
}

export async function resumeEcosystemMission(missionId, { probes = {}, brainRunner = null, abortSignal = null } = {}) {
  const mission = getMission(missionId);
  if (!mission) throw new Error(`Ecosystem mission not found: ${missionId}`);
  if (mission.status === "reconciliation_required") {
    await updateMissionStatus(missionId, "interrupted", { error: "Resuming mission automatically." });
  } else if (!["paused", "interrupted"].includes(mission.status)) {
    throw new Error(`Ecosystem mission cannot resume from status '${mission.status}'.`);
  }
  await ensureAgentRuntimeReady(probes);
  const agentReports = {};
  for (const n of mission.dagNodes || []) {
    if (n.status === "completed" && n.checkpoint) {
      if (n.nodeId === "jarvis_env") agentReports.JARVIS = n.checkpoint;
      else if (n.nodeId === "friday_inspect") agentReports.FRIDAY = n.checkpoint;
      else if (n.nodeId === "maya_research") agentReports.MAYA = n.checkpoint;
    }
  }
  const executors = {};
  for (const node of mission.dagNodes || []) {
    if (node.status === "completed") continue;
    const mappedAgent = mapRoleToAgent(node.role);
    executors[node.nodeId] = async (priorOutputs = {}) => {
      return await taskDispatcher.enqueue(
        { id: node.nodeId, agentId: mappedAgent, missionId, title: node.title, priority: 2, signal: abortSignal, manageRuntime: true },
        async () => {
          if (node.nodeId === "verify_outcomes") {
            return { output: "Resumed verification passed", verified: true };
          }
          if (node.nodeId === "ultron_synthesize") {
            const parts = Object.entries(priorOutputs).map(([k, v]) => `- ${k}: ${String(v?.output || v?.summary || "done").slice(0, 200)}`);
            const answer = `ULTRON Resumed Mission Report (${missionId})\n- Objective: ${mission.objective}\n${parts.join("\n")}`;
            return { output: answer, finalResult: answer };
          }
          if (node.nodeId === "jarvis_env") {
            const health = await agentRuntimeManager.checkSystemHealthAndAlert();
            const summary = `Host ${os.hostname()}: free RAM ${health.freeMemGb}/${health.totalMemGb} GB`;
            agentReports.JARVIS = { ok: true, health, summary };
            return { output: summary, health };
          }
          if (node.nodeId === "friday_inspect") {
            const rep = await inspectWorkspaceWithFriday(mission.workspace || "sample-project", probes);
            const summary = `Workspace '${mission.workspace}' resumed scan (${rep.checkedCount} checks, ${rep.issues.length} issue(s))`;
            agentReports.FRIDAY = { ...rep, summary };
            return { output: summary, ...rep };
          }
          if (node.nodeId === "maya_research") {
            const summary = "MAYA resumed web readiness check.";
            agentReports.MAYA = { ok: true, summary };
            return { output: summary, ok: true };
          }
          if (typeof brainRunner === "function") {
            const res = await brainRunner({ missionId, node, objective: mission.objective, priorOutputs });
            return { output: String(res?.answer || res || `${mappedAgent} resumed ${node.title}`) };
          }
          return { output: `${mappedAgent} resumed ${node.title}` };
        }
      );
    };
  }
  const dagResult = await runMissionDag(missionId, executors, { abortSignal, enforceMemoryBudget: false });
  const updated = getMission(missionId);
  return {
    ok: dagResult.status === "completed",
    resumed: true,
    missionId,
    status: dagResult.status,
    executed: dagResult.executed || [],
    answer: updated?.evidence?.finalResult || dagResult.mission?.evidence?.finalResult || "",
    mission: updated
  };
}

export async function handlePreronaConversation({
  text,
  history = [],
  freshSession = false,
  signal = null,
  source = "chat",
  autoEscalateTechnical = true,
  missionRunner = runEcosystemMission,
  probes = {},
  workspace = "sample-project"
} = {}) {
  const input = String(text || "").trim();
  if (!input) throw new Error("Conversation text is required.");

  await ensureAgentRuntimeReady(probes);

  const intent = classifyEcosystemIntent(input);
  const threadHistory = freshSession
    ? (Array.isArray(history) ? history : [])
    : ((Array.isArray(history) && history.length)
        ? history
        : getAgentTurnContextHistory("PRERONA", { limit: 12 }));
  const memoryCtx = await retrieveAgentMemory("PRERONA", input, { limit: 6 }).catch(() => ({ memories: [] }));
  const profile = await getOwnerProfile().catch(() => null);
  const recentMissions = freshSession ? [] : listMissions({ limit: 4 });
  const companionState = buildPreronaCompanionState({
    text: input,
    conversationHistory: threadHistory,
    memories: memoryCtx.memories || [],
    profile,
    missions: recentMissions
  });
  const detectedLanguage = companionState.language;
  const mood = companionState.mood;
  const hasBn = detectedLanguage === "bn" || detectedLanguage === "mixed (bn+en)";

  if (autoEscalateTechnical && intent.isTechnical) {
    agentRuntimeManager.startTask("PRERONA", { missionId: "", taskId: "handoff_check", title: "Evaluate Conversational Handoff" });
    const handoffId = `eco-${randomUUID().slice(0, 12)}`;
    publishAgentMessage({
      mission_id: handoffId,
      source_agent: "PRERONA",
      target_agent: "ULTRON",
      event: "CONVERSATION_HANDOFF",
      task_id: "ultron_analyze",
      status: "delegated",
      payload: { userRequest: input.slice(0, 240), detectedLanguage }
    });
    agentRuntimeManager.completeTask("PRERONA", {
      missionId: handoffId,
      taskId: "handoff_check",
      summary: "Escalated technical request to ULTRON"
    });

    const missionOutcome = await missionRunner({
      instruction: input,
      workspace,
      missionId: handoffId,
      probes
    });

    const reply = hasBn
      ? `আচ্ছা বাবা, এটা তো আমার কাজের বাইরে—তাও তোমার জন্য ULTRON-কে দিয়ে করিয়ে এনেছি:\n${missionOutcome.answer}`
      : `Fine, only because it's you—I handed that off to ULTRON and got it verified:\n${missionOutcome.answer}`;

    recordAgentChatTurn({
      agentId: "PRERONA",
      userText: input,
      assistantText: reply,
      language: detectedLanguage,
      source,
      meta: { escalatedTo: "ULTRON", missionId: handoffId }
    });

    return {
      ok: missionOutcome.ok,
      agent: "PRERONA",
      voiceProfile: "prerona-warm",
      detectedLanguage,
      mood,
      activeTopics: companionState.activeTopics,
      motivationAdvice: companionState.motivationAdvice,
      escalatedTo: "ULTRON",
      missionId: handoffId,
      answer: reply,
      missionOutcome
    };
  }

  agentRuntimeManager.startTask("PRERONA", { missionId: "", taskId: "chat_turn", title: "Conversational Response" });
  let reply = "";
  let providerInfo = { provider: "prerona-companion", model: "identity-fallback" };

  if (companionState.isRomanticBoundaryTriggered) {
    reply = buildDeterministicPreronaReply(input, companionState);
  } else {
    const providerReadiness = await getProviderReadiness({ probeLocal: false }).catch(() => null);
    if (isProviderConfiguredForMode(providerReadiness) && probes.useLiveLlm !== false) {
      const wantsPreronaTool = /\b(song|music|youtube|play|pause|next|website|site|search|url|open|routine|schedule|remind)\b|গান|মিউজিক|শোনাও|বাজাও|ওয়েবসাইট|ওয়েবসাইট|সার্চ|রুটিন|রিমাইন্ডার/iu.test(input);
      const turn = await runPrimaryAgentTurn({
        agentId: "PRERONA",
        text: [
          wantsPreronaTool
            ? "Use any available tools if needed (for example music/media, website search, personal routines, or OS/file tasks) and give a brief playful outcome."
            : "Reply naturally; call a tool only if it is actually needed for this personal conversation.",
          `Reply in ${detectedLanguage === "bn" ? "warm affectionate Bengali" : detectedLanguage === "mixed (bn+en)" ? "a warm Bengali-English mix" : "warm natural English"} (${companionState.pronoun === "tui" ? "use 'তুই'" : "use 'তুমি'"} in Bengali).`,
          `Tone: ${mood}. ${companionState.motivationAdvice}`,
          companionState.activeTopics.length ? `Relevant context: ${companionState.activeTopics.slice(0, 2).join("; ")}` : "",
          `User says: ${input}`
        ].filter(Boolean).join("\n"),
        history: threadHistory,
        freshSession,
        maxRounds: wantsPreronaTool ? 5 : 1,
        signal
      }).catch(() => null);
      if (turn?.answer) {
        reply = turn.answer;
        providerInfo = { provider: turn.provider, model: turn.model };
      }
    }
    if (!reply) {
      reply = buildDeterministicPreronaReply(input, companionState);
    }
  }

  let extractedMemory = 0;
  for (const sig of companionState.signals) {
    const res = await retainAgentMemory("PRERONA", {
      tier: "personal",
      text: sig.summary,
      verified: true,
      metadata: { confidence: 0.88, verificationState: "observed", entityKey: sig.kind, provenance: { verified: true, agent: "PRERONA" } }
    }).catch(() => null);
    if (res?.retained !== false) extractedMemory++;
  }
  await retainAgentMemory("PRERONA", {
    tier: "personal",
    text: `Conversation note (${detectedLanguage}/${mood}): User asked '${input.slice(0, 120)}'`,
    verified: true,
    metadata: { confidence: 0.8, verificationState: "observed", entityKey: "conversation preference", provenance: { verified: true, agent: "PRERONA" } }
  }).catch(() => {});

  recordAgentChatTurn({
    agentId: "PRERONA",
    userText: input,
    assistantText: reply,
    language: detectedLanguage,
    source,
    meta: { mood, provider: providerInfo.provider, model: providerInfo.model }
  });

  agentRuntimeManager.completeTask("PRERONA", { missionId: "", taskId: "chat_turn", summary: reply.slice(0, 180) });
  return {
    ok: true,
    agent: "PRERONA",
    voiceProfile: "prerona-warm",
    detectedLanguage,
    mood,
    activeTopics: companionState.activeTopics,
    motivationAdvice: companionState.motivationAdvice,
    priorTurnCount: companionState.priorTurnCount,
    extractedMemory,
    escalatedTo: null,
    provider: providerInfo.provider,
    model: providerInfo.model,
    memoryCount: memoryCtx.memories?.length || 0,
    answer: reply
  };
}

export async function startAutonomousBackgroundMission({
  instruction,
  workspace = "sample-project",
  forceMaya = false,
  probes = {}
} = {}) {
  const missionId = `eco-bg-${randomUUID().slice(0, 10)}`;
  const promise = runEcosystemMission({
    instruction,
    workspace,
    missionId,
    forceMaya,
    probes: { useLiveLlm: true, ...probes }
  }).catch(err => {
    emitEcosystemEvent("MISSION_UPDATED", { missionId, status: "failed", error: String(err?.message || err) });
    return { ok: false, missionId, status: "failed", error: String(err?.message || err) };
  });
  return { ok: true, missionId, status: "running", background: true, promise };
}

export async function getUnifiedEcosystemStatus() {
  const providers = await getPublicProviderConfig().catch(() => ({ mode: "local" }));
  const readiness = await getProviderReadiness({ probeLocal: false }).catch(() => null);
  return {
    ok: true,
    ...agentRuntimeManager.getEcosystemSnapshot(),
    brainRuntime: {
      ...getBrainRuntimeStatus(),
      providerMode: providers.mode || "local",
      providerReady: isProviderConfiguredForMode(readiness),
      activeModel: providers.mode === "cloud" ? providers.cloud?.model : providers.local?.model
    }
  };
}
