import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-privileged-ops-"));
process.env.ULTRON_DATA_DIR = temp;

const {
  executePrivilegedOperation,
  getPrivilegedOperationsSnapshot
} = await import("../ultron-core/ultron-system/privileged-operations.mjs");
const { getSystemGraphStatus, updateSystemGraphOperationalState } = await import("../ultron-core/ultron-knowledge/system-graph.mjs");
const { closeMemoryDb, verifyAuditChain } = await import("../ultron-core/ultron-memory/memory-db.mjs");

const approvedBroker = {
  getStatus: async () => ({
    connected: true,
    clientAuthorized: true,
    serviceAccount: "LocalSystem"
  }),
  restartSpooler: async () => ({
    ok: true,
    action: "restart_spooler",
    service: "Spooler",
    initialState: "RUNNING",
    finalState: "RUNNING",
    verified: true,
    recovery: { attempted: false, restoredOriginalState: false }
  })
};

try {
  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", ownerConfirmed: false, brokerClient: approvedBroker }),
    /explicit owner confirmation/i
  );

  const success = await executePrivilegedOperation({
    action: "restart_spooler",
    ownerConfirmed: true,
    brokerClient: approvedBroker
  });
  assert.equal(success.ok, true);
  assert.equal(success.verification.postcondition, true);
  assert.ok(success.operationId);
  assert.ok(success.auditEntryId);

  let snapshot = getPrivilegedOperationsSnapshot({ limit: 10 });
  assert.equal(snapshot.audit.integrity.valid, true);
  assert.equal(snapshot.audit.entries.length, 2, "request and success phases should be audited");
  assert.equal(snapshot.audit.entries[0].detail.phase, "succeeded");

  await assert.rejects(
    () => executePrivilegedOperation({
      action: "restart_service",
      service: "BITS",
      ownerConfirmed: false,
      brokerClient: approvedBroker
    }),
    /explicit owner confirmation/i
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
    service: "WinDefend",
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
  const bitsRestart = await executePrivilegedOperation({
    action: "restart_service",
    service: "BITS",
    ownerConfirmed: true,
    brokerClient: restartServiceBroker
  });
  assert.equal(bitsRestart.ok, true);
  assert.equal(bitsRestart.verification.service, "BITS");
  await assert.rejects(
    () => executePrivilegedOperation({
      action: "restart_service",
      service: "WinDefend",
      ownerConfirmed: true,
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
        service: "Spooler",
        initialState: "RUNNING",
        finalState: "RUNNING",
        verified: false,
        recovery: { attempted: true, restoredOriginalState: true }
      };
      throw error;
    }
  };

  await assert.rejects(
    () => executePrivilegedOperation({ action: "restart_spooler", ownerConfirmed: true, brokerClient: failingBroker }),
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
    () => executePrivilegedOperation({ action: "restart_spooler", ownerConfirmed: true, brokerClient: disconnectedBroker }),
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
      dependencies: ["system:ultron-core/ultron-desktop", "system:ultron-engines/ultron-windows-native"]
    }]
  });
  const finalGraphWithCompanion = await getSystemGraphStatus();
  assert.ok(finalGraphWithCompanion.operationalState.edges.some(
    x => x.from === "runtime:desktop-companion" && x.to === "system:ultron-core/ultron-desktop"
  ));
  assert.equal(
    finalGraphWithCompanion.operationalState.components.find(x => x.id === "runtime:recovery-engine").status,
    "manual_review_required"
  );
  const manualReviewBeforeSuccess = snapshot.recovery.status;

  await executePrivilegedOperation({
    action: "restart_spooler",
    ownerConfirmed: true,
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
