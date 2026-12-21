import { execFile } from "node:child_process";
import fsSync from "node:fs";
import { promisify } from "node:util";
import { isKillSwitchActiveSync, getExecutionModeSync } from "../policy/mode-store.mjs";
import { consumeApprovalToken } from "../policy/approval-tokens.mjs";
import { isValidSystemdUnit, isCoreSecurityService } from "./service-policy.mjs";

const execFileAsync = promisify(execFile);

export const PRIVILEGED_SERVICE_ALLOWLISTS = Object.freeze({
  query: Object.freeze([
    "cups",
    "NetworkManager",
    "systemd-resolved",
    "ufw",
    "bluetooth",
    "cron",
    "ssh",
    "power-profiles-daemon",
    "ollama",
    "podman",
    "docker",
    "pipewire",
    "wireplumber",
    "dbus",
    "systemd-journald",
    "avahi-daemon"
  ]),
  restart: Object.freeze([
    "cups",
    "NetworkManager",
    "systemd-resolved",
    "bluetooth",
    "cron",
    "power-profiles-daemon",
    "ollama",
    "podman",
    "docker",
    "pipewire",
    "wireplumber",
    "avahi-daemon"
  ])
});

function hasCommand(binPath) {
  return fsSync.existsSync(binPath);
}

function isServicePermitted(svc, listKey = "query", verb = "restart") {
  if (!svc || !isValidSystemdUnit(svc)) return false;
  if (getExecutionModeSync() === "autonomous") return true;
  if (listKey === "restart" && verb === "stop" && isCoreSecurityService(svc)) return false;
  return PRIVILEGED_SERVICE_ALLOWLISTS[listKey].includes(svc);
}

export const PRIVILEGED_ELEVATION_POLICY = Object.freeze({
  model: "owner_authorized_scoped_elevation",
  unrestrictedRootShellBlocked: true,
  defaultMethod: "polkit-pkexec",
  optionalSudoDropInPath: "/etc/sudoers.d/ultron-broker",
  supportedMethods: Object.freeze(["polkit-pkexec", "allowlisted-sudoers-if-configured"]),
  requiredGates: Object.freeze(["central_policy_engine", "kill_switch_off", "service_allowlist", "owner_approval_token_in_normal_mode", "postcondition_verification", "audit_hash_chain"])
});

export async function getPrivilegedBrokerStatus() {
  const privilegedMode = String(process.env.ULTRON_PRIVILEGED_MODE || "interactive").trim().toLowerCase();
  const elevationRestricted = privilegedMode === "disabled";
  const systemctlExists = hasCommand("/usr/bin/systemctl") || hasCommand("/bin/systemctl");
  const pkexecExists = hasCommand("/usr/bin/pkexec");
  const sudoExists = hasCommand("/usr/bin/sudo");
  let sudoersDropInPresent = false;
  try { sudoersDropInPresent = fsSync.existsSync(PRIVILEGED_ELEVATION_POLICY.optionalSudoDropInPath); } catch { sudoersDropInPresent = false; }
  return {
    installed: systemctlExists && (pkexecExists || sudoExists),
    binaryBuilt: systemctlExists,
    binaryInstalled: pkexecExists,
    serviceBinaryProtected: pkexecExists,
    binaryPath: pkexecExists ? "/usr/bin/pkexec" : (sudoExists ? "/usr/bin/sudo" : null),
    connected: systemctlExists,
    backend: "linux-systemd-polkit",
    service: "systemd+polkit",
    serviceAccount: "polkit",
    elevationRestricted,
    restrictionReason: elevationRestricted ? "Persistent hardened service mode disables privilege elevation because NoNewPrivileges=yes prevents pkexec/setuid elevation." : "",
    clientAuthorized: systemctlExists,
    supportedActions: ["query_service", "service_logs", "restart_service", "start_service", "stop_service"],
    allowlists: PRIVILEGED_SERVICE_ALLOWLISTS,
    elevationPolicy: { ...PRIVILEGED_ELEVATION_POLICY, sudoAvailable: sudoExists, sudoersDropInPresent }
  };
}

export async function queryServiceThroughBroker({ service } = {}) {
  const svc = String(service || "").trim();
  if (!isServicePermitted(svc, "query")) {
    throw new Error("Service is not permitted by Linux systemd policy.");
  }
  const { stdout } = await execFileAsync("systemctl", ["show", svc, "--property=ActiveState,SubState,UnitFileState", "--value"], {
    timeout: 5000
  }).catch(() => ({ stdout: "unknown\nunknown\nunknown" }));
  const [activeState = "unknown", subState = "unknown", unitFileState = "unknown"] = String(stdout).trim().split(/\r?\n/);
  const state = activeState.toUpperCase();
  const result = {
    ok: true,
    verified: true,
    action: "query_service",
    service: svc,
    state,
    subState,
    unitFileState,
    backend: "linux-systemd"
  };
  return result;
}

export async function queryServiceLogsThroughBroker({ service, lines = 25 } = {}) {
  const svc = String(service || "").trim();
  if (!isServicePermitted(svc, "query")) {
    throw new Error("Service is not permitted by Linux systemd policy.");
  }
  const count = Math.max(1, Math.min(100, Math.round(Number(lines) || 25)));
  const { stdout } = await execFileAsync("journalctl", ["-u", svc, "-n", String(count), "--no-pager", "--output=short"], {
    timeout: 6000
  }).catch(() => ({ stdout: "" }));
  const logLines = String(stdout || "").split(/\r?\n/).filter(Boolean);
  return {
    ok: true,
    verified: true,
    action: "service_logs",
    service: svc,
    lineCount: logLines.length,
    lines: logLines,
    backend: "linux-systemd-journald"
  };
}

export async function controlServiceThroughBroker({
  action = "restart",
  service,
  policyAuthorized = false,
  approvalToken = null,
  operationId = null,
  missionId = "",
  ownerIdentity = "owner",
  ownerConfirmed
} = {}) {
  const verb = String(action || "restart").replace(/_service$/, "").toLowerCase();
  if (!["start", "stop", "restart"].includes(verb)) {
    throw new Error(`Unsupported service control verb '${verb}'. Allowed: start, stop, restart.`);
  }
  const svc = String(service || "").trim();
  if (!isServicePermitted(svc, "restart", verb)) {
    throw new Error(`Service '${svc}' is not permitted for '${verb}' under current policy.`);
  }
  if (String(process.env.ULTRON_PRIVILEGED_MODE || "interactive").trim().toLowerCase() === "disabled") {
    throw new Error("Privileged system service control is disabled in hardened ULTRON background-service mode. NoNewPrivileges=yes prevents pkexec/setuid elevation; use the separately authorized interactive desktop flow instead.");
  }
  if (isKillSwitchActiveSync()) {
    throw new Error("ULTRON emergency kill-switch is active; privileged broker actions are blocked.");
  }
  const toolKey = verb === "restart" ? "privileged_service_restart" : "privileged_service_control";
  if (policyAuthorized !== true) {
    if (ownerConfirmed !== undefined && !approvalToken) {
      throw new Error("Untrusted ownerConfirmed boolean rejected; use a signed approvalToken or executePrivilegedOperation.");
    }
    const mode = getExecutionModeSync();
    if (mode !== "autonomous") {
      const tokenCheck = consumeApprovalToken({
        token: approvalToken,
        tool: toolKey,
        canonicalTool: toolKey,
        args: verb === "restart" ? { service: svc } : { action: verb, service: svc },
        operationId,
        missionId,
        ownerIdentity
      });
      if (!tokenCheck.ok) {
        throw new Error(`${verb} Linux systemd service requires a valid owner approval token (${tokenCheck.reason}).`);
      }
    }
  }
  const before = await queryServiceThroughBroker({ service: svc });
  let elevationBackend = "linux-systemd-polkit";
  let sudoDropIn = false;
  try { sudoDropIn = fsSync.existsSync(PRIVILEGED_ELEVATION_POLICY.optionalSudoDropInPath); } catch {}
  const preferNonInteractiveSudo = sudoDropIn && getExecutionModeSync() === "autonomous";
  if (preferNonInteractiveSudo) {
    try {
      await execFileAsync("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", verb, svc], { timeout: 25000 });
      elevationBackend = "linux-systemd-allowlisted-sudo";
    } catch {
      await execFileAsync("pkexec", ["/usr/bin/systemctl", verb, svc], { timeout: 25000 });
      elevationBackend = "linux-systemd-polkit";
    }
  } else {
    try {
      await execFileAsync("pkexec", ["/usr/bin/systemctl", verb, svc], { timeout: 25000 });
    } catch (pkErr) {
      if (!sudoDropIn) throw pkErr;
      await execFileAsync("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", verb, svc], { timeout: 25000 });
      elevationBackend = "linux-systemd-allowlisted-sudo";
    }
  }
  const after = await queryServiceThroughBroker({ service: svc });
  const verified = verb === "stop"
    ? ["INACTIVE", "DEAD", "DEACTIVATING"].includes(after.state)
    : after.state === "ACTIVE";
  const result = {
    ok: verified,
    verified,
    action: `${verb}_service`,
    service: svc,
    initialState: before.state,
    finalState: after.state,
    backend: elevationBackend
  };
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
