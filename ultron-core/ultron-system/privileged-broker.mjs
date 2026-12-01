import net from "node:net";
import fsSync from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../ultron-memory/store.mjs";

export const PRIVILEGED_BROKER_PIPE = "\\\\.\\pipe\\ULTRON.PrivilegedBroker.v1";
export const PRIVILEGED_BROKER_BUILD_EXE = path.join(APP_ROOT, "ultron-engines", "ultron-windows-native", "build", "ultron_privileged_broker.exe");
export const PRIVILEGED_BROKER_EXE = path.join(process.env.ProgramFiles || "C:\\Program Files", "ULTRON", "PrivilegedBroker", "ultron_privileged_broker.exe");

const REQUEST_TIMEOUT_MS = 1800;

function requestBroker(payload, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (process.platform !== "win32") return Promise.reject(new Error("Privileged OS Broker is Windows-only."));
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: PRIVILEGED_BROKER_PIPE });
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error("Privileged broker request timed out.")));
    socket.once("error", error => finish(error));
    socket.once("end", () => finish(new Error("Privileged broker closed pipe before completing response.")));
    socket.once("close", () => finish(new Error("Privileged broker pipe closed unexpectedly.")));
    socket.once("connect", () => socket.write(JSON.stringify(payload) + "\n", "utf8"));
    socket.on("data", chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > 16384) return finish(new Error("Privileged broker response exceeded protocol limit."));
      chunks.push(buf);
      const nl = buf.indexOf(10);
      if (nl < 0) return;
      const line = Buffer.concat(chunks).toString("utf8").split("\n")[0];
      try {
        finish(null, JSON.parse(line));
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
