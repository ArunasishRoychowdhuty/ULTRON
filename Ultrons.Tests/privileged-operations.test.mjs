import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-privileged-ops-"));
process.env.ULTRON_DATA_DIR = temp;

const {
  executePrivilegedOperation,
  getPrivilegedOperationsSnapshot
} = await import("../Ultrons.Security/privileged/privileged-operations.mjs");
const { issueApprovalToken } = await import("../Ultrons.Security/policy/approval-tokens.mjs");
const { getSystemGraphStatus, updateSystemGraphOperationalState } = await import("../Ultrons.Brain/knowledge/system-graph.mjs");
const { closeMemoryDb, verifyAuditChain } = await import("../Ultrons.Memory/store/memory-db.mjs");

function mintRestartToken(service = "cups") {
  return issueApprovalToken({
    tool: "privileged_service_restart",
    args: { service },
    ownerIdentity: "owner@local"
  }).token;
}

const approvedBroker = {
  getStatus: async () => ({
    connected: true,
    clientAuthorized: true,
    serviceAccount: "polkit"
  }),
  restartSpooler: async () => ({
    ok: true,
    action: "restart_spooler",
    service: "cups",
    initialState: "RUNNING",
    finalState: "RUNNING",
    verified: true,
    recovery: { attempted: false, restoredOriginalState: false }
  })
};

try {
  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", ownerConfirmed: false, brokerClient: approvedBroker }),
    /untrusted|approval token/i
  );
  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", ownerConfirmed: true, brokerClient: approvedBroker }),
    /untrusted|approvalToken/i
  );
  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", brokerClient: approvedBroker }),
    /approval token/i
  );

  const spoolerToken = mintRestartToken("cups");
  const success = await executePrivilegedOperation({
    action: "restart_spooler",
    approvalToken: spoolerToken,
    ownerIdentity: "owner@local",
    brokerClient: approvedBroker
  });
  assert.equal(success.ok, true);
  assert.equal(success.verification.postcondition, true);
  assert.ok(success.operationId);
  assert.ok(success.auditEntryId);

  // Replay of same single-use approval token must be rejected
  await assert.rejects(
    () => executePrivilegedOperation({
      action: "restart_spooler",
      approvalToken: spoolerToken,
      ownerIdentity: "owner@local",
      brokerClient: approvedBroker
    }),
    /token_already_consumed/i
  );

  let snapshot = getPrivilegedOperationsSnapshot({ limit: 10 });
  assert.equal(snapshot.audit.integrity.valid, true);
  assert.equal(snapshot.audit.entries.length, 2, "request and success phases should be audited");
  assert.equal(snapshot.audit.entries[0].detail.phase, "succeeded");

  await assert.rejects(
    () => executePrivilegedOperation({
      action: "restart_service",
      service: "NetworkManager",
      brokerClient: approvedBroker
    }),
    /approval token/i
  );
  const queryBroker = {
    getStatus: approvedBroker.getStatus,
    queryService: async ({ service }) => ({
      ok: true,
      action: "query_service",
      service,
      state: "RUNNING",
      verified: true
    })
  };
  const serviceQuery = await executePrivilegedOperation({
    action: "query_service",
    service: "ufw",
    brokerClient: queryBroker
  });
  assert.equal(serviceQuery.ok, true);
  assert.equal(serviceQuery.verification.state, "RUNNING");
  assert.equal(serviceQuery.verification.postcondition, true);
  assert.equal(serviceQuery.recovery.status, "not_applicable");

  const restartServiceBroker = {
    getStatus: approvedBroker.getStatus,
    restartService: async ({ service, ownerConfirmed }) => ({
      ok: ownerConfirmed === true,
      action: "restart_service",
      service,
      initialState: "RUNNING",
      finalState: "RUNNING",
      verified: true,
      recovery: { attempted: false, restoredOriginalState: false }
    })
  };
  const nmRestart = await executePrivilegedOperation({
    action: "restart_service",
    service: "NetworkManager",
    approvalToken: mintRestartToken("NetworkManager"),
    ownerIdentity: "owner@local",
    brokerClient: restartServiceBroker
  });
  assert.equal(nmRestart.ok, true);
  assert.equal(nmRestart.verification.service, "NetworkManager");
  const linuxActiveRestart = await executePrivilegedOperation({
    action: "restart_service",
    service: "ollama",
    approvalToken: mintRestartToken("ollama"),
    ownerIdentity: "owner@local",
    brokerClient: {
      ...restartServiceBroker,
      restartService: async ({ service, ownerConfirmed }) => ({
        ok: ownerConfirmed === true,
        action: "restart_service",
        service,
        initialState: "INACTIVE",
        finalState: "ACTIVE",
        verified: true,
        recovery: { attempted: false, restoredOriginalState: false }
      })
    }
  });
  assert.equal(linuxActiveRestart.ok, true);
  assert.equal(linuxActiveRestart.verification.postcondition, true);
  const podmanQuery = await executePrivilegedOperation({
    action: "query_service",
    service: "podman",
    brokerClient: queryBroker
  });
  assert.equal(podmanQuery.ok, true);
  await assert.rejects(
    () => executePrivilegedOperation({
      action: "restart_service",
      service: "unknown-unlisted-daemon",
      approvalToken: mintRestartToken("unknown-unlisted-daemon"),
      ownerIdentity: "owner@local",
      brokerClient: restartServiceBroker
    }),
    /not in the Broker restart allowlist/i
  );

  const graph = await getSystemGraphStatus();
  const runtime = graph.operationalState;
  assert.ok(runtime.components.some(x => x.id === "runtime:privileged-broker"));
  assert.ok(runtime.components.some(x => x.id === "runtime:action-audit-log"));
  assert.ok(runtime.components.some(x => x.id === "runtime:recovery-engine"));
  assert.ok(runtime.edges.some(x => x.from === "runtime:recovery-engine" && x.to === "runtime:action-audit-log"));
  assert.equal(runtime.recentOperations[0].status, "succeeded");

  const failingBroker = {
    getStatus: approvedBroker.getStatus,
    restartSpooler: async () => {
      const error = new Error("Synthetic broker restart failure");
      error.brokerResult = {
        ok: false,
        action: "restart_spooler",
        service: "cups",
        initialState: "RUNNING",
        finalState: "RUNNING",
        verified: false,
        recovery: { attempted: true, restoredOriginalState: true }
      };
      throw error;
    }
  };

  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", approvalToken: mintRestartToken("cups"), ownerIdentity: "owner@local", brokerClient: failingBroker }),
    /Synthetic broker restart failure/
  );

  snapshot = getPrivilegedOperationsSnapshot({ limit: 10 });
  assert.equal(snapshot.audit.integrity.valid, true);
  assert.equal(snapshot.audit.entries[0].detail.phase, "failed");
  assert.equal(snapshot.audit.entries[0].detail.recovery.restoredOriginalState, true);
  assert.equal(snapshot.recovery.status, "restored_after_failure");

  const finalGraph = await getSystemGraphStatus();
  assert.equal(finalGraph.operationalState.recentOperations[0].status, "failed");
  assert.equal(
    finalGraph.operationalState.components.find(x => x.id === "runtime:recovery-engine").status,
    "restored_after_failure"
  );
  const disconnectedBroker = {
    getStatus: approvedBroker.getStatus,
    restartSpooler: async () => {
      throw new Error("Synthetic pipe disconnect after dispatch");
    }
  };
  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", approvalToken: mintRestartToken("cups"), ownerIdentity: "owner@local", brokerClient: disconnectedBroker }),
    /Synthetic pipe disconnect/
  );

  snapshot = getPrivilegedOperationsSnapshot({ limit: 10 });
  assert.equal(snapshot.audit.integrity.valid, true);
  assert.equal(snapshot.audit.entries[0].detail.phase, "failed");
  assert.equal(snapshot.audit.entries[0].detail.recovery.status, "manual_review_required");
  assert.equal(snapshot.recovery.status, "manual_review_required");

  await updateSystemGraphOperationalState({
    componentUpdates: [{
      id: "runtime:desktop-companion",
      name: "Desktop Companion",
      status: "running",
      dependencies: ["system:Ultrons.Execution/desktop", "system:Ultrons.Execution/engines/linux-native"]
    }]
  });
  const finalGraphWithCompanion = await getSystemGraphStatus();
  assert.ok(finalGraphWithCompanion.operationalState.edges.some(
    x => x.from === "runtime:desktop-companion" && x.to === "system:Ultrons.Execution/desktop"
  ));
  assert.equal(
    finalGraphWithCompanion.operationalState.components.find(x => x.id === "runtime:recovery-engine").status,
    "manual_review_required"
  );
  const manualReviewBeforeSuccess = snapshot.recovery.status;

  await executePrivilegedOperation({
    action: "restart_spooler",
    approvalToken: mintRestartToken("cups"),
    ownerIdentity: "owner@local",
    brokerClient: approvedBroker
  });
  snapshot = getPrivilegedOperationsSnapshot({ limit: 10 });
  assert.equal(snapshot.audit.integrity.valid, true);
  assert.equal(snapshot.recovery.status, "ready", "a newer verified operation should clear stale recovery state");

  const finalGraphAfterRecovery = await getSystemGraphStatus();
  assert.equal(
    finalGraphAfterRecovery.operationalState.components.find(x => x.id === "runtime:recovery-engine").status,
    "ready"
  );
  assert.equal(verifyAuditChain(5000).valid, true);

  console.log("ULTRON privileged operation tests passed:", JSON.stringify({
    auditEntries: snapshot.audit.entries.length,
    manualReviewBeforeSuccess,
    recoveryAfterVerifiedSuccess: snapshot.recovery.status,
    graphComponents: finalGraphAfterRecovery.operationalState.components.length
  }));
} finally {
  closeMemoryDb();
  await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
}
