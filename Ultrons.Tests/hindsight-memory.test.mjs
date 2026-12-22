import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-hindsight-mem-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, getMemoryDb, recordTaskTrace, listTaskTraces, addMemoryRecord, deleteMemoryRecord } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { upsertMemoryEmbedding } = await import("../Ultrons.Memory/store/vector-memory.mjs");
const {
  HINDSIGHT_NETWORKS,
  retainMemory,
  retainAgentMemory,
  retrieveAgentMemory,
  writeMemory,
  promoteMemory,
  upsertMemoryTriple,
  searchMemory,
  retrieveMemoryContext,
  reflectMemories,
  recordMemoryFeedback,
  readMemoryMetadata,
  searchMemoryGraph,
  getMemoryGatewayStatus
} = await import("../Ultrons.Memory/store/memory-gateway.mjs");

try {
  await ensureStore();
  assert.deepEqual(HINDSIGHT_NETWORKS, ["world", "experience", "entity_summary", "belief"]);

  // 1. Autonomous memory policy: secret-like content is stored (redaction applies to traces/audit)
  const secretMemory = await retainMemory({ text: "OpenAI api_key=sk-1234567890abcdefghijklmno", category: "semantic" });
  assert.ok(secretMemory.id, "Autonomous mode stores memory without a policy-level secret rejection");

  // 2. Retain across 4 networks + automatic triple extraction + deduplication
  const world1 = await retainMemory({
    text: "Ultron uses Google Chrome for testing",
    category: "semantic",
    metadata: { confidence: 0.7, verificationState: "observed", entityKey: "ultron" }
  });
  assert.equal(world1.metadata.network, "world");
  assert.ok(world1.triples.length >= 1, "retainMemory should extract entity triple");

  const dup = await retainMemory({
    text: "Ultron uses Google Chrome for testing",
    category: "semantic",
    metadata: { confidence: 0.75, verificationState: "observed" }
  });
  assert.equal(dup.deduplicated, true, "Duplicate active memory should deduplicate cleanly");

  // 3. Contradiction resolution / evolving belief superseding
  const world2 = await retainMemory({
    text: "Ultron uses Obscura headless browser",
    category: "semantic",
    metadata: { confidence: 0.95, verificationState: "verified", entityKey: "ultron" }
  });
  assert.equal(readMemoryMetadata(world1.id).verificationState, "superseded", "Contradictory older fact should be superseded");
  assert.equal(readMemoryMetadata(world1.id).supersededBy, world2.id);

  const activeUltronGraph = searchMemoryGraph({ entity: "Ultron", predicate: "uses" });
  assert.equal(activeUltronGraph.length, 1);
  assert.match(activeUltronGraph[0].object, /Obscura/i);

  // 4. Belief & Experience networks + expired memory filtering
  const belief = await retainMemory({
    text: "Owner prefers terse technical Bengali and English summaries",
    category: "personal",
    metadata: { confidence: 0.92, verificationState: "verified", entityKey: "owner" }
  });
  assert.equal(belief.metadata.network, "belief");

  const expired = await retainMemory({
    text: "Ultron temporary port 9999 debug flag",
    category: "semantic",
    metadata: { validUntil: "2020-01-01T00:00:00.000Z", confidence: 0.8, verificationState: "observed" }
  });

  // 5. Reflect: synthesize entity summaries & consolidate verified facts
  const reflected = await reflectMemories({ entity: "ultron" });
  assert.equal(reflected.ok, true);
  assert.ok(reflected.summariesUpdated.some(s => s.entityKey === "ultron"));
  assert.equal(readMemoryMetadata(world2.id).lifecycleStage, "consolidated");

  // 6. TEMPR 4-way RRF Recall (lexical + semantic + graph + temporal)
  const recall = searchMemory("Obscura browser", { limit: 5 });
  assert.equal(recall.mode, "tempr_rrf");
  assert.ok(recall.items.some(i => i.id === world2.id));
  assert.ok(!recall.items.some(i => i.id === world1.id), "Superseded fact must be excluded from active recall");
  assert.ok(!recall.items.some(i => i.id === expired.id), "Expired memory must be excluded from active recall");
  assert.ok(recall.items[0].metadata.temprScore > 0);
  assert.ok(recall.entitySummaries.some(es => es.entity_key === "ultron"));

  const ctx = await retrieveMemoryContext("Ultron browser", { limit: 5 });
  assert.ok(ctx.entitySummaries.some(es => es.entity_key === "ultron"));
  assert.equal(ctx.retrieval.mode, "tempr_rrf");

  // 7. Memory feedback adjusts confidence and can reject bad entries
  const fb1 = recordMemoryFeedback(belief.id, { signal: "helpful", note: "accurate preference" });
  assert.ok(fb1.confidence > 0.92);
  const bad = await retainMemory({ text: "Outdated stale hallucination claim", category: "semantic", metadata: { confidence: 0.4, verificationState: "unverified" } });
  const fb2 = recordMemoryFeedback(bad.id, { signal: "wrong", note: "incorrect" });
  assert.equal(fb2.verificationState, "rejected");

  const status = getMemoryGatewayStatus();
  assert.ok(status.entitySummaries >= 1);
  assert.ok(status.superseded >= 1);
  assert.ok(status.events >= 4);
  assert.ok(status.versions >= 4);
  assert.ok(status.feedback >= 2);

  // 8. Phase 5: task_traces schema + recordTaskTrace / listTaskTraces with secret redaction
  const db = getMemoryDb();
  const traceCols = db.prepare("PRAGMA table_info(task_traces)").all().map(c => c.name);
  for (const col of [
    "mission_id", "agent_id", "task_id", "tool_call_id", "ts",
    "risk_level", "approval_ref", "input_summary", "output_summary",
    "verification_json", "error_info", "recovery_json"
  ]) {
    assert.ok(traceCols.includes(col), `task_traces must include column ${col}`);
  }

  const traced = recordTaskTrace({
    missionId: "mission-p5-1",
    agentId: "coding",
    taskId: "task-1",
    toolCallId: "call-1",
    riskLevel: "L1",
    approvalRef: "apr-123",
    inputSummary: "Run tool with api_key=sk-1234567890abcdefghijklmnop",
    outputSummary: "Connected using Bearer my_super_secret_token_999",
    verification: { verified: true, token: "ghp_1234567890abcdefghij1234567890", exitCode: 0 },
    errorInfo: "password=MySecretPassword123 failed",
    recovery: { strategy: "retry", apiKey: "AIzaSyD-123456789012345678901234567890" }
  });
  assert.equal(traced.missionId, "mission-p5-1");
  assert.ok(!traced.inputSummary.includes("sk-1234567890"), "input_summary must redact secrets");
  assert.ok(!traced.outputSummary.includes("my_super_secret_token_999"), "output_summary must redact Bearer token");
  assert.ok(!traced.verificationJson.includes("ghp_1234567890"), "verification_json must redact tokens");
  assert.ok(!traced.errorInfo.includes("MySecretPassword123"), "error_info must redact password");
  assert.ok(!traced.recoveryJson.includes("AIzaSyD-"), "recovery_json must redact apiKey");
  assert.equal(traced.verification.verified, true);
  assert.equal(traced.verification.token, "[REDACTED]");

  const listedTraces = listTaskTraces({ missionId: "mission-p5-1", agentId: "coding" });
  assert.equal(listedTraces.length, 1);
  assert.equal(listedTraces[0].taskId, "task-1");

  // 9. Phase 5: writeMemory & upsertMemoryTriple accept autonomous memory content
  const written = await writeMemory({ text: "-----BEGIN RSA PRIVATE KEY-----\nMIIE", category: "semantic" });
  assert.ok(written.id, "writeMemory must store content in autonomous mode");
  const triple = upsertMemoryTriple({ subject: "Svc", predicate: "uses", object: "ghp_1234567890abcdefghij1234567890" });
  assert.ok(triple.id, "upsertMemoryTriple must store content in autonomous mode");

  // 10. Phase 5: Evidence-based promotion (unverified output never becomes verified permanent memory)
  const unverifiedModel = await retainMemory({
    text: "Model guesses Ultron uses FakeEngineX",
    category: "semantic",
    source: "model-output",
    metadata: { confidence: 0.99, verificationState: "verified", entityKey: "ultron" }
  });
  assert.notEqual(readMemoryMetadata(unverifiedModel.id).verificationState, "verified", "Model output without evidence must not become verified");
  assert.equal(readMemoryMetadata(unverifiedModel.id).lifecycleStage, "candidate");
  await reflectMemories({ entity: "ultron" });
  assert.equal(readMemoryMetadata(unverifiedModel.id).lifecycleStage, "candidate", "reflectMemories must never consolidate unverified memory");
  recordMemoryFeedback(unverifiedModel.id, { signal: "helpful", note: "looks plausible" });
  assert.notEqual(readMemoryMetadata(unverifiedModel.id).verificationState, "verified", "Helpful feedback alone must not verify unverified memory");

  assert.throws(
    () => promoteMemory(unverifiedModel.id, { evidence: null }),
    /without verification evidence/i
  );
  const flaggedUnverified = await retainMemory({
    text: "Unverified probe claim about Port 7777",
    category: "semantic",
    verified: false,
    metadata: { confidence: 0.5, verificationState: "verified" }
  });
  assert.equal(readMemoryMetadata(flaggedUnverified.id).verificationState, "unverified");
  const promoted = promoteMemory(flaggedUnverified.id, {
    evidence: { verified: true, testCommand: "node --test", exitCode: 0 },
    verifier: "verifier"
  });
  assert.equal(promoted.metadata.verificationState, "verified");

  // 11. Phase 5: Agent memoryScope isolation in retrieveMemoryContext
  await retainMemory({
    text: "Coding repo uses TypeScript strict mode in packages",
    category: "semantic",
    metadata: { confidence: 0.9, verificationState: "verified", accessScope: "workspace_project_knowledge" }
  });
  await retainMemory({
    text: "Host systemd unit diagnostic socket path",
    category: "semantic",
    metadata: { confidence: 0.9, verificationState: "verified", accessScope: "host_configuration_diagnostics" }
  });
  await retainMemory({
    text: "Unverified speculation about host systemd unit",
    category: "semantic",
    source: "model-output",
    metadata: { confidence: 0.5, verificationState: "unverified", accessScope: "execution_evidence_only" }
  });

  const verifierCtx = await retrieveMemoryContext("systemd diagnostic speculation", {
    memoryScope: "execution_evidence_only",
    limit: 10
  });
  assert.equal(verifierCtx.retrieval.memoryScope, "execution_evidence_only");
  assert.equal(verifierCtx.profile, null, "Verifier execution_evidence_only scope must exclude owner personal profile");
  assert.ok(!verifierCtx.memories.some(m => m.metadata.verificationState === "unverified"), "execution_evidence_only must exclude unverified memories");
  assert.ok(!verifierCtx.memories.some(m => m.metadata.accessScope === "host_configuration_diagnostics"), "execution_evidence_only must not leak host-scoped memories");

  const codingCtx = await retrieveMemoryContext("TypeScript systemd diagnostic", {
    memoryScope: "workspace_project_knowledge",
    limit: 10
  });
  assert.ok(codingCtx.memories.some(m => m.text.includes("TypeScript strict mode")));
  assert.ok(!codingCtx.memories.some(m => m.metadata.accessScope === "host_configuration_diagnostics"), "coding scope must not leak host diagnostics scope");

  // 12. Local bilingual 128-dim dense vector activation + shared owner memory across all personas
  await retainAgentMemory("MAYA", { tier: "semantic", text: "Bengaluru Metro Yellow Line schedule documentation", verified: true, metadata: { confidence: 0.9, verificationState: "verified", provenance: { verified: true } } });
  const mayaVecCtx = await retrieveAgentMemory("MAYA", "Bengaluru Metro documentation", { limit: 5 });
  assert.equal(mayaVecCtx.retrieval.mode, "tempr_rrf+dense");
  assert.ok(mayaVecCtx.memories.some(m => m.text.includes("Bengaluru Metro")));
  const jarvisSharedCtx = await retrieveAgentMemory("JARVIS", "Bengaluru Metro documentation", { limit: 5 });
  assert.ok(jarvisSharedCtx.memories.some(m => m.text.includes("Bengaluru Metro")), "JARVIS must recall the owner's shared MAYA memory without a manual handoff");
  const preronaSharedCtx = await retrieveAgentMemory("PRERONA", "Bengaluru Metro documentation", { limit: 5 });
  assert.ok(preronaSharedCtx.memories.some(m => m.text.includes("Bengaluru Metro")), "PRERONA must use the same approved owner memory");
  const sharedMemory = mayaVecCtx.memories.find(m => m.text.includes("Bengaluru Metro"));
  assert.equal(sharedMemory.metadata.accessScope, "global", "persona-authored memories must be stored in shared owner scope");

  console.log("PASS: SQLite Hindsight 4-network + TEMPR 4-way RRF recall + task_traces + scoped retrieval + evidence promotion verified.");
} finally {
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}
