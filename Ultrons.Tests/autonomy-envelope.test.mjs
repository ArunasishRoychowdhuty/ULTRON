import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempData = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-autonomy-envelope-"));
process.env.ULTRON_DATA_DIR = tempData;

const { getMemoryDb, closeMemoryDb, verifyAuditChain } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/mode-store.mjs");
const {
  AUTONOMY_LEVELS,
  BLAST_RADIUS,
  MISSION_LEASE_CLASSES,
  grantMissionLease,
  revokeMissionLease,
  consumeMissionLease,
  getMissionLeaseStatus
} = await import("../Ultrons.Security/policy/mission-leases.mjs");
const { evaluatePolicy } = await import("../Ultrons.Security/policy/policy-engine.mjs");

function insertMission(id) {
  getMemoryDb().prepare(
    "INSERT INTO missions (id, objective, created_at, updated_at) VALUES (?, ?, ?, ?)"
  ).run(id, "Autonomy envelope integration test", new Date().toISOString(), new Date().toISOString());
}

try {
  await setExecutionMode("normal", { actor: "test", reason: "autonomy-envelope-test" });
  const db = getMemoryDb();
  insertMission("mission-lease-main");

  assert.equal(AUTONOMY_LEVELS.L0_OBSERVE, 0);
  assert.equal(AUTONOMY_LEVELS.L4_PRIVILEGED, 4);
  assert.equal(BLAST_RADIUS.SYSTEM, 4);
  assert.deepEqual(Object.keys(MISSION_LEASE_CLASSES), [
    "app.launch",
    "desktop.window.focus",
    "desktop.window.manage"
  ]);

  const granted = grantMissionLease({
    missionId: "mission-lease-main",
    classes: ["app.launch"],
    ttlSeconds: 60,
    budget: 1,
    level: "L2"
  });
  assert.equal(granted.level, "L2");
  assert.equal(granted.remaining, 1);

  const first = evaluatePolicy({
    toolName: "launch_app",
    args: { app: "firefox" },
    missionId: "mission-lease-main",
    actorRole: "assistant"
  });
  assert.equal(first.allowed, true);
  assert.equal(first.reason, "mission_lease_valid");
  assert.equal(first.leaseId, granted.leaseId);
  assert.equal(first.actionClass, "app.launch");

  const spent = getMissionLeaseStatus("mission-lease-main");
  assert.equal(spent.used, 1);
  assert.equal(spent.remaining, 0);
  assert.equal(spent.active, false);

  const exhausted = evaluatePolicy({
    toolName: "launch_app",
    args: { app: "firefox" },
    missionId: "mission-lease-main",
    actorRole: "assistant"
  });
  assert.equal(exhausted.allowed, false);
  assert.equal(exhausted.decision, "require_approval");

  // A lease is bound to its mission and action class; it does not authorize shell or UI-input actions.
  const otherMission = evaluatePolicy({
    toolName: "launch_app",
    args: { app: "firefox" },
    missionId: "different-mission",
    actorRole: "assistant"
  });
  assert.equal(otherMission.allowed, false);
  assert.equal(otherMission.decision, "require_approval");

  const noShellLease = grantMissionLease({
    missionId: "mission-lease-main",
    classes: ["app.launch"],
    ttlSeconds: 60,
    budget: 5,
    level: "L2"
  });
  const shell = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq" },
    missionId: "mission-lease-main",
    actorRole: "assistant"
  });
  assert.equal(shell.allowed, false);
  assert.equal(shell.decision, "require_approval");

  const revoked = revokeMissionLease({ missionId: "mission-lease-main", leaseId: noShellLease.leaseId });
  assert.equal(revoked.revokedCount, 1);
  assert.equal(getMissionLeaseStatus("mission-lease-main").active, false);

  assert.throws(() => grantMissionLease({
    missionId: "mission-lease-main",
    classes: ["app.launch"],
    ttlSeconds: 60,
    budget: 1,
    level: "L3"
  }), /Only L2 reversible/);

  assert.throws(() => grantMissionLease({
    missionId: "mission-lease-main",
    classes: ["run_shell_command"],
    ttlSeconds: 60,
    budget: 1,
    level: "L2"
  }), /not eligible/);

  insertMission("mission-lease-expiry");
  const expiring = grantMissionLease({
    missionId: "mission-lease-expiry",
    classes: ["desktop.window.focus"],
    ttlSeconds: 60,
    budget: 2,
    level: "L2"
  });
  db.prepare("UPDATE approval_lease SET expires_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 1000).toISOString(), expiring.leaseId);
  const expired = evaluatePolicy({
    toolName: "linux_focus",
    args: { hwnd: 123 },
    missionId: "mission-lease-expiry",
    actorRole: "assistant"
  });
  assert.equal(expired.allowed, false);
  assert.equal(expired.decision, "require_approval");

  assert.equal(verifyAuditChain().valid, true);
  console.log("PASS: Mission-scoped L2 autonomy lease, action-class enforcement, budget, expiry, revocation and audit verified.");
} finally {
  closeMemoryDb();
  await fs.rm(tempData, { recursive: true, force: true });
}
