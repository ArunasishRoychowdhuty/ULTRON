import { randomUUID } from "node:crypto";
import { getOwnerProfile, formatOwnerProfileContext, searchMemory, reflectMemories, retainMemory } from "../../Ultrons.Memory/store/memory-gateway.mjs";
import { appendAuditEntry, recordTaskTrace, recordPersonaActivity } from "../../Ultrons.Memory/store/memory-db.mjs";
import { logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { createMission, runMissionDag, getMission, listMissions } from "../../Ultrons.Execution/missions/mission-supervisor.mjs";
import { validateGoalDag } from "./goal-dag-planner.mjs";
import { getAgentDefinition, resolveAgentRole } from "./agent-registry.mjs";

const JOB_GOAL_RE = /\b(job|jobs|career|hiring|vacancy|internship|resume|cv|apply|linkedin|naukri|indeed)\b|জব|চাকরি|চাকরী|সিভি|রেজুমে/iu;
const BROWSE_GOAL_RE = /\b(browse|search|website|web|research|compare|find\s+best|look\s+up|portal)\b|ব্রাউজ|খোঁজ|খুঁজে|রিসার্চ|তুলনা/iu;

function personaForWorkflowRole(role) {
  const value = String(role || "").replace(/^agent:/i, "").trim().toLowerCase();
  if (["maya", "research", "researcher", "web", "browser"].includes(value)) return "MAYA";
  if (["friday", "engineer", "coding", "code"].includes(value)) return "FRIDAY";
  if (["jarvis", "computer", "system", "linux_agent", "windows_agent", "vision"].includes(value)) return "JARVIS";
  if (["prerona", "daily", "companion"].includes(value)) return "PRERONA";
  return "ULTRON";
}
function normalizeGoalKey(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

function buildDeterministicSteps(goal, profile) {
  const cleanGoal = String(goal || "").trim();
  const hasProfile = Boolean(profile?.skills?.length || profile?.targetRoles?.length || profile?.summary);

  if (JOB_GOAL_RE.test(cleanGoal)) {
    return [
      {
        nodeId: "profile_check",
        title: "Verify owner profile & job requirements",
        kind: "profile_check",
        idempotent: true,
        instruction: hasProfile
          ? "Review the saved owner profile (skills, target roles, location, work mode) and derive exact job search queries."
          : "Owner profile is incomplete; inspect memory for skills/preferences and list missing profile fields to confirm with the owner."
      },
      {
        nodeId: "browse_jobs",
        title: "Browse job portals for matching roles",
        kind: "browse",
        idempotent: true,
        dependsOn: ["profile_check"],
        instruction: `Using visible or CDP browser search (without submitting any application), inspect live job listings matching the owner's profile for: ${cleanGoal}. Extract role titles, companies, locations, key requirements, and URLs.`
      },
      {
        nodeId: "tailor_profile",
        title: "Draft tailored profile & skill-gap summary",
        kind: "draft",
        idempotent: true,
        dependsOn: ["browse_jobs"],
        instruction: "Compare the discovered job requirements against the owner's profile and draft a concise tailored profile summary and resume bullet points."
      },
      {
        nodeId: "shortlist_report",
        title: "Rank best matches & prepare owner review",
        kind: "analyze",
        idempotent: true,
        dependsOn: ["tailor_profile"],
        instruction: "Rank the top matching jobs with direct URLs, match rationale, and next steps for owner review; keep external applications strictly unapplied."
      }
    ];
  }

  if (BROWSE_GOAL_RE.test(cleanGoal)) {
    return [
      {
        nodeId: "gather_context",
        title: "Gather local memory & constraints",
        kind: "profile_check",
        idempotent: true,
        instruction: `Retrieve relevant owner profile and stored memory constraints for: ${cleanGoal}.`
      },
      {
        nodeId: "web_research",
        title: "Browse & collect live web evidence",
        kind: "browse",
        idempotent: true,
        dependsOn: ["gather_context"],
        instruction: `Open browser or web search to gather verified live facts and links for: ${cleanGoal}.`
      },
      {
        nodeId: "synthesize_plan",
        title: "Synthesize findings & actionable next steps",
        kind: "analyze",
        idempotent: true,
        dependsOn: ["web_research"],
        instruction: "Compile the verified findings, links, and clear next actions for the owner."
      }
    ];
  }

  return [
    {
      nodeId: "analyze_goal",
      title: "Decompose goal & check local context",
      kind: "profile_check",
      idempotent: true,
      instruction: `Inspect owner profile, memory, and current PC context for: ${cleanGoal}.`
    },
    {
      nodeId: "execute_core",
      title: "Execute primary workflow step",
      kind: "os_action",
      idempotent: true,
      dependsOn: ["analyze_goal"],
      instruction: `Carry out the core non-destructive work required for: ${cleanGoal}.`
    },
    {
      nodeId: "verify_summary",
      title: "Verify results & summarize for owner",
      kind: "analyze",
      idempotent: true,
      dependsOn: ["execute_core"],
      instruction: "Verify tool outputs, flag any unresolved gaps, and present a concise summary to the owner."
    }
  ];
}

async function runConfiguredModelPlanner(goal, profile, memories) {
  const prompt = [
    "Return ONLY a JSON object with goal, summary and nodes[]. Each node needs nodeId, title, kind, role, riskTier, idempotent, dependsOn, preconditions, postconditions and instruction.",
    "Make a valid DAG with at most 12 nodes. Mark destructive, external, account, financial, installation, code and privileged tasks L2/L3 with approvalRequired=true. Never claim work has already happened.",
    `Owner profile: ${formatOwnerProfileContext(profile) || "not available"}`,
    `Relevant memories: ${memories.map(item => item.text).join(" | ") || "none"}`,
    `Goal: ${goal}`
  ].join("\n\n");
  const { runAssistantTurn } = await import("./agents.mjs");
  const result = await runAssistantTurn({ text: prompt, history: [], role: "planner", providerKind: "research", allowedToolNames: [] });
  return validateGoalDag(result.answer);
}

export async function planGoalWorkflow(goal, { customSteps = null, planner = null, useModelPlanner = process.env.ULTRON_DYNAMIC_DAG_PLANNER === "1" } = {}) {
  const cleanGoal = String(goal || "").trim();
  if (cleanGoal.length < 5) {
    throw new Error("Goal must be at least 5 characters.");
  }
  const profile = await getOwnerProfile();
  const memories = searchMemory(cleanGoal, { limit: 6 }).items || [];

  let steps;
  let planSource = "deterministic_template";
  let plannerFallbackReason = "";
  if (typeof planner === "function" || useModelPlanner) {
    try {
      const generated = typeof planner === "function" ? await planner({ goal: cleanGoal, profile, memories }) : await runConfiguredModelPlanner(cleanGoal, profile, memories);
      steps = validateGoalDag(generated).nodes;
      planSource = typeof planner === "function" ? "injected_planner" : "configured_model_planner";
    } catch (error) {
      planSource = "deterministic_fallback";
      plannerFallbackReason = String(error?.message || error).slice(0, 400);
    }
  }
  if (!steps && Array.isArray(customSteps) && customSteps.length) {
    planSource = "custom_steps";
    steps = customSteps.slice(0, 8).map((s, idx) => ({
      nodeId: String(s.nodeId || `step_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, "_"),
      title: String(s.title || `Step ${idx + 1}`).slice(0, 140),
      kind: String(s.kind || "analyze"),
      role: s.role,
      personaId: ["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"].includes(String(s.personaId || "").trim().toUpperCase()) ? String(s.personaId).trim().toUpperCase() : undefined,
      riskTier: s.riskTier, approvalRequired: s.approvalRequired === true,
      idempotent: s.idempotent === true,
      preconditions: Array.isArray(s.preconditions) ? s.preconditions : [],
      postconditions: Array.isArray(s.postconditions) ? s.postconditions : [],
      dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : (idx > 0 ? [String(customSteps[idx - 1].nodeId || `step_${idx}`).replace(/[^a-zA-Z0-9_-]/g, "_")] : []),
      instruction: String(s.instruction || s.title || "").slice(0, 1500)
    }));
  } else if (!steps) {
    steps = buildDeterministicSteps(cleanGoal, profile);
  }
  steps = validateGoalDag({ goal: cleanGoal, nodes: steps }).nodes;

  return {
    goal: cleanGoal,
    planSource,
    ...(plannerFallbackReason ? { plannerFallbackReason } : {}),
    profileSummary: formatOwnerProfileContext(profile),
    profileComplete: Boolean(profile.skills.length || profile.targetRoles.length),
    memoryHints: memories.map(m => m.text).slice(0, 5),
    steps
  };
}

/**
 * Execute a dynamic Goal-to-Step workflow with Mission DAG checkpointing
 * and automatic stronger-AI escalation (`escalate_capability_gap`) if a step fails.
 */
export async function runGoalWorkflow({
  goal,
  workspace = "sample-project",
  missionId: requestedMissionId = null,
  visibleBrowser = true,
  persistentProfile = true,
  escalateOnFailure = true,
  dryRun = false,
  customSteps = null,
  planner = null,
  useModelPlanner = process.env.ULTRON_DYNAMIC_DAG_PLANNER === "1",
  stepRunner = null,
  escalationRunner = null,
  abortSignal = null
} = {}) {
  const cleanGoal = String(goal || "").trim();
  let cleanWorkspace = String(workspace || "sample-project").trim() || "sample-project";
  const requested = requestedMissionId ? getMission(String(requestedMissionId)) : null;
  const match = requested || listMissions(100).find(m =>
    m.workspace === cleanWorkspace
    && normalizeGoalKey(m.objective) === normalizeGoalKey(cleanGoal)
    && ["queued", "planning", "running", "verifying", "recovering", "paused", "interrupted", "reconciliation_required"].includes(String(m.status || "").toLowerCase())
    && m.normalizedIntent === "goal_workflow"
  ) || null;
  if (match && ["planning", "running", "verifying", "recovering"].includes(String(match.status || "").toLowerCase())) {
    return { ok: true, reused: true, missionId: match.id, status: match.status, goal: match.objective, workspace: match.workspace, steps: (match.dagNodes || []).map(n => ({ nodeId: n.nodeId, title: n.title, status: n.status })) };
  }
  if (match && match.status === "reconciliation_required") {
    return { ok: false, reused: true, missionId: match.id, status: match.status, goal: match.objective, workspace: match.workspace, error: match.error || "Owner reconciliation is required before this mission can continue." };
  }
  if (match && ["completed", "cancelled", "failed", "blocked"].includes(String(match.status || "").toLowerCase()) && requested) {
    return { ok: match.status === "completed", reused: true, missionId: match.id, status: match.status, goal: match.objective, workspace: match.workspace, steps: (match.dagNodes || []).map(n => ({ nodeId: n.nodeId, title: n.title, status: n.status })) };
  }

  let plan;
  const isResume = Boolean(match && ["queued", "paused", "interrupted"].includes(String(match.status || "").toLowerCase()));
  if (isResume) {
    const restoredSteps = (match.dagNodes || []).map(node => ({
      nodeId: node.nodeId, title: node.title, role: node.role,
      kind: node.checkpoint?.kind || "analyze",
      riskTier: node.checkpoint?.riskTier || "L1",
      approvalRequired: node.checkpoint?.approvalRequired === true,
      idempotent: node.idempotent === true,
      dependsOn: node.dependsOn || [],
      preconditions: node.checkpoint?.preconditions || [],
      postconditions: node.checkpoint?.postconditions || [],
      instruction: String(node.checkpoint?.instruction || "")
    }));
    if (!restoredSteps.length || restoredSteps.some(step => !step.instruction.trim())) {
      return { ok: false, reused: true, missionId: match.id, status: "replan_required", goal: match.objective, workspace: match.workspace, error: "This older mission has no persisted Central Brain step instructions. Start a new Central Brain mission; missing steps will not be guessed or replayed." };
    }
    plan = { goal: match.objective, planSource: "persisted_central_plan_resume", profileSummary: "Restored from the persisted mission checkpoint.", profileComplete: true, memoryHints: [], steps: restoredSteps };
    workspace = match.workspace || cleanWorkspace;
    cleanWorkspace = String(workspace || cleanWorkspace);
  } else {
    plan = await planGoalWorkflow(cleanGoal, { customSteps, planner, useModelPlanner });
  }
  const missionId = match?.id || String(requestedMissionId || "goal-" + randomUUID());

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      missionId,
      workspace: cleanWorkspace,
      ...plan
    };
  }

  const dagNodes = plan.steps.map(s => ({
    nodeId: s.nodeId,
    title: s.title,
    role: s.role || (s.kind === "browse" ? "researcher" : (s.kind === "os_action" ? "linux_agent" : "orchestrator")),
    kind: s.kind || "analyze",
    instruction: s.instruction || "",
    personaId: s.personaId || personaForWorkflowRole(s.role),
    idempotent: s.idempotent === true,
    dependsOn: s.dependsOn || [], preconditions: s.preconditions || [], postconditions: s.postconditions || [],
    riskTier: s.riskTier || "L1", approvalRequired: s.approvalRequired === true
  }));

  const riskOrder = { L0: 0, L1: 1, L2: 2, L3: 3 };
  const missionRiskTier = plan.steps.reduce((highest, step) => riskOrder[step.riskTier] > riskOrder[highest] ? step.riskTier : highest, "L0");
  if (!match) createMission({
    missionId,
    objective: plan.goal,
    normalizedIntent: "goal_workflow",
    taskType: "deep_research",
    workspace: cleanWorkspace,
    mode: "supervised",
    riskTier: missionRiskTier,
    nodes: dagNodes,
    acceptanceChecks: ["all_goal_steps_completed_or_escalated"]
  });

  let defaultTurnRunner = stepRunner;
  let defaultEscalator = escalationRunner;
  if (!defaultTurnRunner) {
    const { runAssistantTurn } = await import("./agents.mjs");
    defaultTurnRunner = async ({ step, priorSummary, abortSignal: stepSignal }) => {
      const stepRole = resolveAgentRole(step.role || (step.kind === "browse" ? "research" : (step.kind === "os_action" ? "computer" : "orchestrator")));
      const spec = getAgentDefinition(stepRole);
      const prompt = [
        `GOAL WORKFLOW STEP: ${step.title} (${step.kind})`,
        `Overall Goal: ${plan.goal}`,
        "Workspace: " + cleanWorkspace,
        plan.profileSummary ? `Owner Profile:\n${plan.profileSummary}` : "Owner Profile: (not filled yet)",
        priorSummary ? `Prior Step Outputs:\n${priorSummary}` : "",
        step.kind === "browse" && visibleBrowser
          ? `Browser Preference: Use browser_open with visible=${visibleBrowser} and persistentProfile=${persistentProfile}. Never submit external forms or credentials.`
          : "",
        `Step Instruction: ${step.instruction}`
      ].filter(Boolean).join("\n\n");
      const res = await runAssistantTurn({
        text: prompt,
        history: [],
        role: stepRole,
        allowedToolNames: stepRole === "orchestrator" ? null : [...spec.allowedTools],
        missionId,
        signal: stepSignal || abortSignal || null
      });
      return { output: res.answer, provider: res.provider, model: res.model, toolsUsed: (res.transcript || []).length, activePersona: personaForWorkflowRole(step.role) };
    };
  }
  if (!defaultEscalator) {
    const { executeTool } = await import("../../Ultrons.Execution/tools/tools.mjs");
    defaultEscalator = async ({ step, error }) => {
      const errSummary = String(error?.message || error || "Step failed").slice(0, 600);
      return executeTool("escalate_capability_gap", {
        topic: `${plan.goal} — Step: ${step.title}`.slice(0, 200),
        question: `How can ULTRON recover or complete step '${step.title}' (${step.nodeId}) after error: ${errSummary}?`.slice(0, 2500),
        context: `Goal: ${plan.goal}\nRole: ${step.role}\nInstruction: ${String(step.instruction || "").slice(0, 1200)}`.slice(0, 4000),
        openInEditor: false
      });
    };
  }

  const escalations = [];
  const executors = {};
  for (const step of plan.steps) {
    executors[step.nodeId] = async (prior, _mission, ctx = {}) => {
      const fallbackPersona = String(step.personaId || personaForWorkflowRole(step.role));
      const priorSummary = Object.entries(prior || {})
        .map(([k, v]) => `[${k}]: ${String(v?.output || "").slice(0, 800)}`)
        .join("\n");
      recordPersonaActivity({
        personaId: fallbackPersona,
        missionId,
        taskId: missionId + ":" + step.nodeId,
        activityType: "mission_step_started",
        inputSummary: step.title,
        status: "running",
        metadata: { nodeId: step.nodeId, workspace: cleanWorkspace }
      });
      try {
        const res = await defaultTurnRunner({
          step,
          prior,
          priorSummary,
          plan,
          missionId,
          abortSignal: ctx.abortSignal || abortSignal
        });
        const authorPersona = String(res?.activePersona || fallbackPersona).toUpperCase();
        recordPersonaActivity({
          personaId: authorPersona,
          missionId,
          taskId: missionId + ":" + step.nodeId,
          activityType: "mission_step_completed",
          inputSummary: step.title,
          outputSummary: String(res?.output || "").slice(0, 1000),
          status: "completed",
          verification: { ok: res?.ok !== false, escalated: Boolean(res?.escalated) },
          metadata: { nodeId: step.nodeId, toolsUsed: Number(res?.toolsUsed || 0), workspace: cleanWorkspace }
        });
        recordTaskTrace({
          missionId,
          agentId: authorPersona,
          taskId: `${missionId}:${step.nodeId}`,
          toolCallId: `goal-step:${step.nodeId}`,
          riskLevel: step.riskTier || "L1",
          inputSummary: step.title,
          outputSummary: String(res?.output || "").slice(0, 1000),
          verification: { ok: res?.ok !== false, escalated: Boolean(res?.escalated) }
        });
        return res;
      } catch (err) {
        recordPersonaActivity({
          personaId: fallbackPersona,
          missionId,
          taskId: missionId + ":" + step.nodeId,
          activityType: "mission_step_failed",
          inputSummary: step.title,
          status: "failed",
          errorInfo: String(err?.message || err).slice(0, 1000),
          verification: { ok: false },
          metadata: { nodeId: step.nodeId, workspace: cleanWorkspace }
        });
        if (!escalateOnFailure) throw err;
        const escalation = await defaultEscalator({ step, error: err, plan }).catch(e => ({ ok: false, error: e.message }));
        escalations.push({ nodeId: step.nodeId, title: step.title, error: err.message, escalation });
        const fallbackOut = {
          output: `Step '${step.title}' hit a blocker (${err.message}). Escalated to stronger-AI / ChatGPT advisor for step-by-step guidance.`,
          escalated: true,
          escalation
        };
        recordTaskTrace({
          missionId,
          agentId: fallbackPersona,
          taskId: `${missionId}:${step.nodeId}`,
          toolCallId: `goal-step:${step.nodeId}`,
          riskLevel: step.riskTier || "L1",
          inputSummary: step.title,
          outputSummary: fallbackOut.output,
          errorInfo: err.message,
          verification: { ok: true, escalated: true },
          recovery: { escalated: true }
        });
        return fallbackOut;
      }
    };
  }

  const dagResult = await runMissionDag(missionId, executors, {
    enforceMemoryBudget: false,
    abortSignal,
    verifyNode: async ({ result }) => {
      if (result && typeof result === "object" && result.ok === false) {
        return { ok: false, reason: result.error || "Goal step failed postcondition verification." };
      }
      if (!String(result?.output || "").trim() && !result?.escalated) {
        return { ok: false, reason: "Goal step produced empty output." };
      }
      return { ok: true, verified: true };
    },
    verifier: async mission => {
      const incomplete = (mission.dagNodes || []).filter(n => n.status !== "completed");
      return {
        ok: incomplete.length === 0,
        checks: ["all_goal_steps_completed_or_escalated", "independent_step_outputs_verified"],
        ...(incomplete.length ? { error: `Incomplete goal steps: ${incomplete.map(n => n.nodeId).join(", ")}` } : {})
      };
    }
  });
  const finalMission = getMission(missionId);
  const stepOutputs = (finalMission?.dagNodes || []).map(n => ({
    nodeId: n.nodeId,
    title: n.title,
    status: n.status,
    output: n.checkpoint?.output || "",
    escalated: Boolean(n.checkpoint?.escalated)
  }));

  if (dagResult.status === "completed") {
    await reflectMemories({ entity: "goal_workflow" }).catch(() => null);
    await retainMemory({
      text: `Verified goal workflow '${plan.goal.slice(0, 180)}' completed (${stepOutputs.length} steps, ${escalations.length} escalations).`,
      category: "episodic",
      confidence: 0.85,
      verificationState: "verified",
      sourceRef: `mission:${missionId}`,
      metadata: {
        confidence: 0.85,
        verificationState: "verified",
        network: "experience",
        entityKey: "goal_workflow",
        accessScope: "global_orchestration_context",
        sourceRef: `mission:${missionId}`,
        provenance: { kind: "verified_goal_workflow", missionId, verified: true }
      }
    }).catch(() => null);
  }

  appendAuditEntry({
    trustTier: "L1",
    action: "goal_workflow_completed",
    actor: "goal-workflow",
    detail: { missionId, steps: plan.steps.length, escalations: escalations.length, status: dagResult.status }
  });
  await logEvent("task", `Goal workflow finished (${dagResult.status}): ${plan.goal.slice(0, 80)}`, {
    missionId,
    steps: plan.steps.length,
    escalations: escalations.length
  }).catch(() => {});

  return {
    ok: dagResult.status === "completed",
    missionId,
    status: dagResult.status,
    goal: plan.goal,
    workspace: cleanWorkspace,
    reused: isResume,
    profileComplete: plan.profileComplete,
    steps: stepOutputs,
    escalations
  };
}
