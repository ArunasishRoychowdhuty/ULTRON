import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const unitPath = new URL("../Ultrons.Runtime/scripts/ultron-v2.service", import.meta.url);
const installerPath = new URL("../Ultrons.Runtime/scripts/install-systemd-service.sh", import.meta.url);
const unit = await fs.readFile(unitPath, "utf8");
const installer = await fs.readFile(installerPath, "utf8");
const previousMode = process.env.ULTRON_PRIVILEGED_MODE;

test("persistent user unit keeps privilege escalation disabled and marks broker restricted", async () => {
  assert.match(unit, /^NoNewPrivileges=yes$/m);
  assert.match(unit, /^RestrictSUIDSGID=yes$/m);
  assert.match(unit, /^UMask=0077$/m);
  assert.match(unit, /^Environment=ULTRON_PRIVILEGED_MODE=disabled$/m);
  assert.match(unit, /^Environment=ULTRON_AUTONOMOUS_MESSAGES=1$/m);
  assert.ok(installer.includes('systemd-analyze --user verify "$UNIT_DST"'));
  assert.ok(!installer.includes('systemd-analyze --user verify "$UNIT_DST" || true'));
});

test("hardened service context reports elevation restriction and rejects privileged mutation", async () => {
  process.env.ULTRON_PRIVILEGED_MODE = "disabled";
  const { getPrivilegedBrokerStatus, controlServiceThroughBroker } = await import("../Ultrons.Security/privileged/privileged-broker.mjs");
  const status = await getPrivilegedBrokerStatus();
  assert.equal(status.elevationRestricted, true);
  assert.match(status.restrictionReason, /NoNewPrivileges/i);
  await assert.rejects(
    () => controlServiceThroughBroker({ action: "restart", service: "cups", policyAuthorized: true }),
    /disabled.*NoNewPrivileges.*pkexec/i
  );
});

test.after(() => {
  if (previousMode === undefined) delete process.env.ULTRON_PRIVILEGED_MODE;
  else process.env.ULTRON_PRIVILEGED_MODE = previousMode;
});
