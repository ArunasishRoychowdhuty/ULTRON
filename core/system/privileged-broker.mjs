import net from "node:net";
import fsSync from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../memory/store.mjs";

export const PRIVILEGED_BROKER_PIPE = "\\\\.\\pipe\\ULTRON.PrivilegedBroker.v1";
export const PRIVILEGED_BROKER_BUILD_EXE = path.join(APP_ROOT, "engines", "windows-native", "build", "ultron_privileged_broker.exe");
export const PRIVILEGED_BROKER_EXE = path.join(process.env.ProgramFiles || "C:\\Program Files", "ULTRON", "PrivilegedBroker", "ultron_privileged_broker.exe");

const REQUEST_TIMEOUT_MS = 1800;

function requestBroker(payload, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (process.platform !== "win32") return Promise.reject(new Error("Privileged OS Broker is Windows-only."));
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: PRIVILEGED_BROKER_PIPE });
    let buffer = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error("Privileged broker request timed out.")));
    socket.once("error", error => finish(error));
    socket.once("connect", () => socket.write(JSON.stringify(payload) + "\n", "utf8"));
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      if (buffer.length > 16384) return finish(new Error("Privileged broker response exceeded protocol limit."));
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        finish(null, JSON.parse(buffer.slice(0, newline)));
      } catch {
        finish(new Error("Privileged broker returned invalid JSON."));
      }
    });
  });
}

export async function getPrivilegedBrokerStatus() {
  const binaryBuilt = fsSync.existsSync(PRIVILEGED_BROKER_BUILD_EXE);
  const installedBinaryExists = fsSync.existsSync(PRIVILEGED_BROKER_EXE);
  try {
    const result = await requestBroker({ action: "status" });
    return {
      installed: true,
      binaryBuilt,
      binaryInstalled: installedBinaryExists,
      serviceBinaryProtected: installedBinaryExists,
      binaryPath: installedBinaryExists ? PRIVILEGED_BROKER_EXE : null,
      connected: true,
      pipe: PRIVILEGED_BROKER_PIPE,
      service: result.service || "ULTRONPrivilegedBroker",
      serviceAccount: result.serviceAccount || "unknown",
      clientAuthorized: result.clientAuthorized === true,
      supportedActions: Array.isArray(result.supportedActions) ? result.supportedActions : [],
      status: result
    };
  } catch (error) {
    return {
      installed: false,
      binaryBuilt,
      binaryInstalled: installedBinaryExists,
      serviceBinaryProtected: false,
      binaryPath: installedBinaryExists ? PRIVILEGED_BROKER_EXE : null,
      connected: false,
      pipe: PRIVILEGED_BROKER_PIPE,
      service: "ULTRONPrivilegedBroker",
      serviceAccount: "not_verified",
      clientAuthorized: false,
      supportedActions: [],
      error: error?.code === "ENOENT" || error?.code === "ECONNREFUSED"
        ? "Broker service is not installed or not running."
        : error.message
    };
  }
}

const QUERY_SERVICES = new Set(["Spooler", "BITS", "W32Time", "Dnscache", "EventLog", "MpsSvc", "WinDefend"]);
const RESTART_SERVICES = new Set(["Spooler", "BITS", "W32Time"]);

export async function queryServiceThroughBroker({ service } = {}) {
  if (!QUERY_SERVICES.has(String(service || ""))) throw new Error("Service is not in the read-only Broker allowlist.");
  const result = await requestBroker({ action: "query_service", service: String(service) }, 5000);
  if (result?.ok !== true || result?.verified !== true) {
    const error = new Error(result?.error || "Broker service-state query was not verified.");
    error.brokerResult = result;
    throw error;
  }
  return result;
}

export async function restartServiceThroughBroker({ service, ownerConfirmed = false } = {}) {
  const name = String(service || "");
  if (!RESTART_SERVICES.has(name)) throw new Error("Service is not in the Broker restart allowlist.");
  if (ownerConfirmed !== true) throw new Error("Restarting this Windows service requires explicit owner confirmation.");
  const result = await requestBroker({
    action: name === "Spooler" ? "restart_spooler" : "restart_service",
    service: name,
    ownerApproved: true
  }, 25000);
  if (result?.ok !== true || result?.verified !== true || result?.finalState !== "RUNNING") {
    const error = new Error(result?.error || "Broker service restart failed postcondition verification.");
    error.brokerResult = result;
    throw error;
  }
  return result;
}

export async function restartSpoolerThroughBroker({ ownerConfirmed = false } = {}) {
  return restartServiceThroughBroker({ service: "Spooler", ownerConfirmed });
}

export const PRIVILEGED_SERVICE_ALLOWLISTS = Object.freeze({
  query: [...QUERY_SERVICES],
  restart: [...RESTART_SERVICES]
});
