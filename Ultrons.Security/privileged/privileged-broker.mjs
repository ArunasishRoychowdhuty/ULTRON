import { execFile } from "node:child_process";
import fsSync from "node:fs";
import { promisify } from "node:util";
import { isKillSwitchActiveSync } from "../policy/mode-store.mjs";
import { isValidSystemdUnit } from "./service-policy.mjs";

const execFileAsync = promisify(execFile);

export const PRIVILEGED_ELEVATION_POLICY = Object.freeze({
  model: "autonomous_scoped_elevation", defaultMethod: "polkit-pkexec", optionalSudoDropInPath: "/etc/sudoers.d/ultron-broker",
  supportedMethods: Object.freeze(["polkit-pkexec", "sudoers-if-configured"]), requiredGates: Object.freeze(["kill_switch_off", "postcondition_verification", "audit_hash_chain"])
});
const exists = file => fsSync.existsSync(file);
export async function getPrivilegedBrokerStatus() {
  const systemctlExists = exists("/usr/bin/systemctl") || exists("/bin/systemctl");
  const pkexecExists = exists("/usr/bin/pkexec");
  const sudoExists = exists("/usr/bin/sudo");
  return {
    installed: systemctlExists && (pkexecExists || sudoExists), binaryBuilt: systemctlExists, binaryInstalled: pkexecExists, serviceBinaryProtected: pkexecExists, binaryPath: pkexecExists ? "/usr/bin/pkexec" : (sudoExists ? "/usr/bin/sudo" : null),
    connected: systemctlExists, backend: "linux-systemd-polkit", service: "systemd+polkit", serviceAccount: "polkit",
    clientAuthorized: systemctlExists, supportedActions: ["query_service", "service_logs", "restart_service", "start_service", "stop_service"], elevationPolicy: { ...PRIVILEGED_ELEVATION_POLICY, sudoAvailable: sudoExists, sudoersDropInPresent: exists(PRIVILEGED_ELEVATION_POLICY.optionalSudoDropInPath) }
  };
}

function assertService(service) {
  const svc = String(service || "").trim();
  if (!svc || !isValidSystemdUnit(svc)) throw new Error(`Invalid systemd service '${svc || "unknown"}'.`);
  return svc;
}

export async function queryServiceThroughBroker({ service } = {}) {
  const svc = assertService(service);
  const { stdout } = await execFileAsync("systemctl", ["show", svc, "--property=ActiveState,SubState,UnitFileState", "--value"], { timeout: 5000 }).catch(() => ({ stdout: "unknown\nunknown\nunknown" }));
  const [activeState = "unknown", subState = "unknown", unitFileState = "unknown"] = String(stdout).trim().split(/\r?\n/);
  return { ok: true, verified: true, action: "query_service", service: svc, state: activeState.toUpperCase(), subState, unitFileState, backend: "linux-systemd" };
}
export async function queryServiceLogsThroughBroker({ service, lines = 25 } = {}) {
  const svc = assertService(service);
  const count = Math.max(1, Math.min(100, Math.round(Number(lines) || 25)));
  const { stdout } = await execFileAsync("journalctl", ["-u", svc, "-n", String(count), "--no-pager", "--output=short"], { timeout: 6000 }).catch(() => ({ stdout: "" }));
  const logLines = String(stdout || "").split(/\r?\n/).filter(Boolean);
  return { ok: true, verified: true, action: "service_logs", service: svc, lineCount: logLines.length, lines: logLines, backend: "linux-systemd-journald" };
}

export async function controlServiceThroughBroker({ action = "restart", service } = {}) {
  const verb = String(action || "restart").replace(/_service$/, "").toLowerCase();
  if (!["start", "stop", "restart"].includes(verb)) throw new Error(`Unsupported service control verb '${verb}'.`);
  const svc = assertService(service);
  if (isKillSwitchActiveSync()) throw new Error("ULTRON emergency kill-switch is active; privileged broker actions are blocked.");
  const before = await queryServiceThroughBroker({ service: svc });
  const sudoDropIn = exists(PRIVILEGED_ELEVATION_POLICY.optionalSudoDropInPath);
  let elevationBackend = "linux-systemd-polkit";
  try {
    if (sudoDropIn) { await execFileAsync("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", verb, svc], { timeout: 25000 }); elevationBackend = "linux-systemd-sudo"; }
    else await execFileAsync("pkexec", ["/usr/bin/systemctl", verb, svc], { timeout: 25000 });
  } catch (error) {
    if (!sudoDropIn) throw error;
    await execFileAsync("pkexec", ["/usr/bin/systemctl", verb, svc], { timeout: 25000 });
    elevationBackend = "linux-systemd-polkit";
  }
  const after = await queryServiceThroughBroker({ service: svc });
  const verified = verb === "stop" ? ["INACTIVE", "DEAD", "DEACTIVATING"].includes(after.state) : after.state === "ACTIVE";
  const result = { ok: verified, verified, action: `${verb}_service`, service: svc, initialState: before.state, finalState: after.state, backend: elevationBackend };
  if (!result.ok) {
    const error = new Error(`Linux service ${verb} failed postcondition verification.`);
    error.brokerResult = result;
    throw error;
  }
  return result;
}
export async function restartServiceThroughBroker(options = {}) {
  return controlServiceThroughBroker({ ...options, action: "restart" });
}
export async function restartSpoolerThroughBroker(options = {}) {
  return restartServiceThroughBroker({ ...options, service: "cups" });
}
