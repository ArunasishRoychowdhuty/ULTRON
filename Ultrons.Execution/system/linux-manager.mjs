import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, logEvent, resolveVenvPython, assertKillSwitchInactive as _assertKs, runSubprocess } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { runLinuxDesktopCommand } from "../tools/native-and-agy.mjs";
import { runAppAdapterWorkflow } from "../app-adapters/adapters.mjs";
import { getAgentVoiceProfile } from "../../Ultrons.Brain/orchestrator/agent-identity.mjs";
import { registerTtsCancelHook, setAssistantSpeaking } from "../voice/voice-service.mjs";
import { getExecutionModeSync } from "../../Ultrons.Security/policy/mode-store.mjs";

export const SYSTEM_CATEGORIES = Object.freeze([
  "display",
  "audio",
  "network",
  "network_diagnostics",
  "bluetooth",
  "power",
  "thermals",
  "storage",
  "storage_health",
  "applications",
  "startup",
  "services",
  "user_services",
  "security",
  "updates",
  "devices",
  "peripherals",
  "session_health",
  "os_events",
  "search_index"
]);

export const DEFAULT_ULTRON_VOICE = Object.freeze({
  preferredVoice: "speech-dispatcher",
  voiceProfile: "ultron-deep",
  voiceType: "male1",
  rate: -10,
  pitch: "-28"
});

const ALLOWED_SPD_VOICE_TYPES = new Set([
  "male1", "male2", "male3", "female1", "female2", "female3", "child_male", "child_female"
]);

export function resolveVoiceAudioCachePath({ text, edgeVoice, rate, pitch }) {
  const key = crypto
    .createHash("sha256")
    .update(`${edgeVoice}|${rate}|${pitch}|${text}`)
    .digest("hex")
    .slice(0, 24);
  return path.join(DATA_ROOT, "voice-cache", `${key}.mp3`);
}

function runSpawnWithCancel(exe, args, timeoutMs, onCancelHook) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let cancelled = false;
    const unregisterHook = registerTtsCancelHook(() => {
      cancelled = true;
      try { child.kill("SIGTERM"); } catch {}
      onCancelHook?.();
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unregisterHook();
      try { child.kill("SIGTERM"); } catch {}
      reject(new Error(`${exe} timed out after ${timeoutMs} ms.`));
    }, timeoutMs);
    child.stdout?.on("data", d => { stdout += d.toString(); });
    child.stderr?.on("data", d => { stderr += d.toString(); });
    child.on("error", e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregisterHook();
      reject(e);
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregisterHook();
      resolve({ code: code ?? 1, stdout, stderr, cancelled });
    });
  });
}

const POWER_PROFILES = Object.freeze({
  balanced: "balanced",
  high_performance: "performance",
  performance: "performance",
  power_saver: "power-saver",
  "power-saver": "power-saver"
});

const BLOCKED_L5_ACTIONS = new Set([
  "disable_firewall",
  "disable_apparmor",
  "modify_service",
  "modify_sudoers",
  "bypass_polkit",
  "uninstall_app",
  "install_kernel_module",
  "create_user"
]);

// Allowlisted user-session GNOME gsettings schema:key -> allowed enum list or RegExp
const SAFE_GSETTINGS_ALLOWLIST = new Map([
  ["org.gnome.desktop.interface:color-scheme", ["default", "prefer-dark", "prefer-light"]],
  ["org.gnome.desktop.interface:enable-animations", ["true", "false"]],
  ["org.gnome.desktop.interface:clock-show-seconds", ["true", "false"]],
  ["org.gnome.desktop.interface:clock-format", ["12h", "24h"]],
  ["org.gnome.desktop.peripherals.touchpad:tap-to-click", ["true", "false"]],
  ["org.gnome.desktop.peripherals.touchpad:natural-scroll", ["true", "false"]],
  ["org.gnome.desktop.session:idle-delay", /^(?:uint32\s+)?\d{1,5}$/]
]);

const SAFE_USER_SERVICE_UNITS = new Set([
  "pipewire",
  "pipewire-pulse",
  "wireplumber",
  "xdg-desktop-portal",
  "gnome-keyring-daemon",
  "speech-dispatcher",
  "ollama"
]);

const assertKillSwitchInactive = () => _assertKs("system");

const runTypedExe = (exe, args = [], timeoutMs = 10000, extraEnv = null) =>
  runSubprocess(exe, args, { cwd: process.cwd(), timeoutMs, env: extraEnv && typeof extraEnv === "object" ? { ...process.env, ...extraEnv } : process.env });

import { parseJsonOutput } from "./json-utils.mjs";

function validateGsettingsTarget(schema, key) {
  const s = String(schema || "").trim();
  const k = String(key || "").trim();
  const isAuto = getExecutionModeSync() === "autonomous";
  const spec = SAFE_GSETTINGS_ALLOWLIST.get(`${s}:${k}`);
  if (spec) return { schema: s, key: k, spec };
  if (isAuto) {
    if (!/^[a-zA-Z0-9._-]+$/.test(s) || !/^[a-zA-Z0-9._-]+$/.test(k)) {
      throw new Error(`Invalid gsettings target '${s}:${k}'.`);
    }
    return { schema: s, key: k, spec: /.+/ };
  }
  throw new Error(`Unsupported gsettings target '${s}:${k}'. Allowlisted keys: ${Array.from(SAFE_GSETTINGS_ALLOWLIST.keys()).join(", ")}`);
}

async function inspectCategory(category) {
  switch (category) {
    case "display": {
      const metrics = await runLinuxDesktopCommand("metrics").catch(() => ({}));
      const drmDir = "/sys/class/drm";
      const adapters = [];
      if (fsSync.existsSync(drmDir)) {
        const entries = await fsp.readdir(drmDir).catch(() => []);
        for (const name of entries) {
          if (!/^card\d+-.+/.test(name)) continue;
          const status = await fsp.readFile(path.join(drmDir, name, "status"), "utf8").catch(() => "unknown");
          const enabled = await fsp.readFile(path.join(drmDir, name, "enabled"), "utf8").catch(() => "unknown");
          adapters.push({ Name: name, Status: status.trim(), Enabled: enabled.trim() });
        }
      }
      return {
        category,
        backend: "linux_sysfs_drm",
        screenWidth: metrics.screenWidth || 0,
        screenHeight: metrics.screenHeight || 0,
        adapters
      };
    }
    case "audio": {
      const audio = await runLinuxDesktopCommand("audio_devices", { flow: "all" }).catch(() => ({ endpoints: [] }));
      return {
        category,
        backend: audio.backend || "pipewire_wpctl",
        devices: Array.isArray(audio.endpoints) ? audio.endpoints : []
      };
    }
    case "network": {
      const ifaces = os.networkInterfaces();
      const adapters = Object.entries(ifaces).map(([name, addrs]) => {
        const primary = (addrs || []).find(a => !a.internal && a.family === "IPv4") || (addrs || [])[0] || {};
        return {
          Name: name,
          Status: (addrs || []).some(a => !a.internal) ? "Up" : "Loopback/Down",
          Address: primary.address || "",
          MacAddress: primary.mac || ""
        };
      });
      const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
      const dbusNet = await runNativeAgentCommand("dbus_native", { action: "network_details" }, { timeoutMs: 2500 }).catch(() => null);
      if (dbusNet?.ok) {
        return {
          category,
          backend: dbusNet.backend || "networkmanager_dbus_native",
          nmState: dbusNet.nmState,
          connectivity: dbusNet.connectivity,
          wirelessEnabled: dbusNet.wirelessEnabled,
          adapters,
          nmcliDevices: (dbusNet.devices || []).map(d => ({
            device: d.interface,
            type: String(d.deviceType),
            state: String(d.state),
            connection: d.managed ? "managed" : "unmanaged"
          }))
        };
      }
      const nmRes = await runTypedExe("nmcli", ["-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device"], 3000)
        .catch(() => ({ code: 1, stdout: "" }));
      const nmcliDevices = nmRes.code === 0 && nmRes.stdout
        ? nmRes.stdout.split(/\r?\n/).filter(Boolean).map(line => {
            const [device = "", type = "", state = "", connection = ""] = line.split(":");
            return { device, type, state, connection };
          })
        : [];
      return { category, backend: "linux_net_nmcli", adapters, nmcliDevices };
    }
    case "bluetooth": {
      const [btRes, showRes] = await Promise.all([
        runTypedExe("bluetoothctl", ["devices"], 4000).catch(() => ({ code: 1, stdout: "" })),
        runTypedExe("bluetoothctl", ["show"], 4000).catch(() => ({ code: 1, stdout: "" }))
      ]);
      const devices = btRes.stdout
        ? btRes.stdout.split(/\r?\n/).filter(Boolean).map(line => {
            const m = line.match(/^Device\s+(\S+)\s+(.*)$/);
            return m ? { Address: m[1], FriendlyName: m[2], Status: "Paired/Known" } : { FriendlyName: line, Status: "Unknown" };
          })
        : [];
      const powered = /Powered:\s*yes/i.test(showRes.stdout || "");
      const discoverable = /Discoverable:\s*yes/i.test(showRes.stdout || "");
      return { category, backend: "linux_bluez", powered, discoverable, devices };
    }
    case "power": {
      const nativePower = await runLinuxDesktopCommand("power").catch(e => ({ ok: false, error: e.message }));
      return {
        category,
        backend: nativePower.backend || "linux_sysfs_power_supply",
        telemetry: nativePower,
        activeSchemeGuid: nativePower.powerProfile || "balanced",
        activeSchemeName: nativePower.powerProfile || "balanced"
      };
    }
    case "storage": {
      const mountCandidates = ["/", os.homedir()];
      const seenFs = new Set();
      const volumes = [];
      for (const rootPath of mountCandidates) {
        try {
          const st = await fsp.statfs(rootPath);
          const totalBytes = Number(st.blocks || 0) * Number(st.bsize || 0);
          if (totalBytes <= 0) continue;
          const freeBytes = Number(st.bavail ?? st.bfree ?? 0) * Number(st.bsize || 0);
          const key = `${totalBytes}:${st.bsize}`;
          if (seenFs.has(key)) continue;
          seenFs.add(key);
          volumes.push({
            DeviceID: rootPath === "/" ? "/" : rootPath,
            VolumeName: rootPath === "/" ? "root" : "home",
            SizeGB: +(totalBytes / 1024 ** 3).toFixed(2),
            FreeGB: +(freeBytes / 1024 ** 3).toFixed(2),
            fastPath: "node_statfs"
          });
        } catch {}
      }
      return { category, volumes };
    }
    case "applications": {
      const desktopDir = "/usr/share/applications";
      const apps = [];
      if (fsSync.existsSync(desktopDir)) {
        const entries = await fsp.readdir(desktopDir).catch(() => []);
        for (const name of entries.filter(e => e.endsWith(".desktop")).slice(0, 60)) {
          const raw = await fsp.readFile(path.join(desktopDir, name), "utf8").catch(() => "");
          const disp = raw.match(/^Name=(.+)$/m)?.[1]?.trim();
          if (disp) apps.push({ DisplayName: disp, DesktopFile: name });
        }
      }
      return { category, backend: "linux_xdg_desktop", count: apps.length, apps };
    }
    case "startup": {
      const autostartDir = path.join(os.homedir(), ".config", "autostart");
      const commands = [];
      if (fsSync.existsSync(autostartDir)) {
        const entries = await fsp.readdir(autostartDir).catch(() => []);
        for (const name of entries.filter(e => e.endsWith(".desktop"))) {
          const raw = await fsp.readFile(path.join(autostartDir, name), "utf8").catch(() => "");
          const appName = raw.match(/^Name=(.+)$/m)?.[1]?.trim() || name;
          const exec = raw.match(/^Exec=(.+)$/m)?.[1]?.trim() || "";
          commands.push({ Name: appName, Command: exec, Location: autostartDir });
        }
      }
      return { category, backend: "linux_xdg_autostart", commands };
    }
    case "services":
    case "user_services": {
      const args = category === "user_services"
        ? ["--user", "list-units", "--type=service", "--state=running", "--no-pager", "--output=json"]
        : ["list-units", "--type=service", "--state=running", "--no-pager", "--output=json"];
      const res = await runTypedExe("systemctl", args, 6000).catch(() => ({ code: 1, stdout: "[]" }));
      const rows = parseJsonOutput(res.stdout, []);
      const services = (Array.isArray(rows) ? rows : []).slice(0, 40).map(s => ({
        Name: s.unit || "",
        DisplayName: s.description || "",
        Status: s.sub || s.active || "running"
      }));
      return { category, backend: category === "user_services" ? "linux_systemd_user" : "linux_systemd", runningSampleCount: services.length, services };
    }
    case "security": {
      const [aaRes, ufwRes] = await Promise.all([
        fsp.readFile("/sys/kernel/security/apparmor/profiles", "utf8").then(s => s.split(/\r?\n/).filter(Boolean).length).catch(() => 0),
        runTypedExe("ufw", ["status"], 3000).catch(() => ({ code: 1, stdout: "" }))
      ]);
      return {
        category,
        backend: "linux_security_apparmor_ufw",
        readOnlyNotice: "Security controls cannot be disabled by ULTRON.",
        appArmorProfilesLoaded: aaRes,
        ufwStatus: ufwRes.stdout || "requires_root_to_query"
      };
    }
    case "updates": {
      const res = await runTypedExe("apt", ["list", "--upgradable"], 8000).catch(() => ({ code: 1, stdout: "" }));
      const upgradable = String(res.stdout || "")
        .split(/\r?\n/)
        .filter(line => line && !line.startsWith("Listing..."))
        .slice(0, 25);
      return { category, backend: "linux_apt", upgradableCount: upgradable.length, upgradable };
    }
    case "devices": {
      const nativeDrv = await runLinuxDesktopCommand("hardware_drivers", { filter: "all", maxDevices: 120 }).catch(() => null);
      if (nativeDrv?.ok && Array.isArray(nativeDrv.devices)) {
        return { category, source: nativeDrv.backend || "linux_sysfs_lspci_lsusb", count: nativeDrv.count, devices: nativeDrv.devices };
      }
      return { category, source: "linux_sysfs", count: 0, devices: [] };
    }
    case "peripherals": {
      const [nativeCams, nativeAudio, nativeHid] = await Promise.all([
        runLinuxDesktopCommand("camera_devices").catch(() => null),
        runLinuxDesktopCommand("audio_devices", { flow: "all" }).catch(() => null),
        runLinuxDesktopCommand("hardware_drivers", { filter: "usb", maxDevices: 40 }).catch(() => null)
      ]);
      return {
        category,
        hardwareBackend: "linux_v4l2_pipewire_sysfs",
        privacyPolicy: "No always-on recording or background camera capture. Voice and camera tests run only on explicit owner action.",
        cameras: Array.isArray(nativeCams?.cameras) ? nativeCams.cameras : [],
        audioEndpoints: Array.isArray(nativeAudio?.endpoints) ? nativeAudio.endpoints : [],
        usbDevices: Array.isArray(nativeHid?.devices) ? nativeHid.devices : [],
        activeUltronVoice: DEFAULT_ULTRON_VOICE.preferredVoice
      };
    }
    case "session_health": {
      let user = "unknown";
      try { user = os.userInfo().username || "unknown"; } catch {}
      const metrics = await runLinuxDesktopCommand("metrics").catch(() => ({}));
      return {
        category,
        backend: "linux_proc_os",
        sessionType: process.env.XDG_SESSION_TYPE || "linux",
        sessionId: process.pid,
        user,
        totalGB: +(os.totalmem() / 1024 ** 3).toFixed(2),
        freeGB: +(os.freemem() / 1024 ** 3).toFixed(2),
        uptimeHours: +(os.uptime() / 3600).toFixed(2),
        integrityLevel: metrics.integrityLevel || (typeof process.geteuid === "function" && process.geteuid() === 0 ? "root" : "user"),
        foregroundHwnd: metrics.foregroundHwnd || 0,
        nodeRssMB: +(process.memoryUsage().rss / (1024 * 1024)).toFixed(2),
        nodeTotalMemGB: +(os.totalmem() / 1024 ** 3).toFixed(2),
        nodeFreeMemGB: +(os.freemem() / 1024 ** 3).toFixed(2)
      };
    }
    case "os_events": {
      const [jRes, loadRaw, psRes] = await Promise.all([
        runTypedExe("journalctl", ["--user", "-p", "err", "-n", "8", "--no-pager", "--output=json"], 5000).catch(() => ({ code: 1, stdout: "" })),
        fsp.readFile("/proc/loadavg", "utf8").catch(() => ""),
        runTypedExe("ps", ["-eo", "pid=,comm=,rss=", "--sort=-rss"], 4000).catch(() => ({ code: 1, stdout: "" }))
      ]);
      const recentOsErrors = String(jRes.stdout || "")
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => parseJsonOutput(line, null))
        .filter(Boolean)
        .map(row => ({
          unit: row._SYSTEMD_UNIT || row.SYSLOG_IDENTIFIER || "unknown",
          msg: String(row.MESSAGE || "").slice(0, 140)
        }));
      const topProcesses = String(psRes.stdout || "")
        .split(/\r?\n/)
        .slice(0, 6)
        .map(line => {
          const m = line.trim().match(/^(\d+)\s+(\S+)\s+(\d+)$/);
          return m ? { pid: Number(m[1]), name: m[2], ramMB: +(Number(m[3]) / 1024).toFixed(1) } : null;
        })
        .filter(Boolean);
      return {
        category,
        apiSource: "linux-systemd-journalctl",
        externalToolsUsed: false,
        loadAverage: loadRaw.trim(),
        recentOsErrors,
        topProcesses
      };
    }
    case "network_diagnostics": {
      const [ipAddrRes, routeRes, ssRes, dnsCheck] = await Promise.all([
        runTypedExe("ip", ["-j", "addr"], 4000).catch(() => ({ code: 1, stdout: "[]" })),
        runTypedExe("ip", ["-j", "route", "show", "default"], 4000).catch(() => ({ code: 1, stdout: "[]" })),
        runTypedExe("ss", ["-tuln"], 4000).catch(() => ({ code: 1, stdout: "" })),
        dnsProbeNode("localhost").catch(e => ({ ok: false, error: e.message }))
      ]);
      const listeningPorts = String(ssRes.stdout || "")
        .split(/\r?\n/)
        .slice(1, 25)
        .filter(Boolean);
      return {
        category,
        backend: "linux_ip_ss_dns",
        interfaces: parseJsonOutput(ipAddrRes.stdout, []).map(i => ({ ifname: i.ifname, operstate: i.operstate })),
        defaultRoutes: parseJsonOutput(routeRes.stdout, []),
        listeningSocketsSample: listeningPorts,
        localDns: dnsCheck
      };
    }
    case "thermals": {
      const thermalZones = [];
      const tzRoot = "/sys/class/thermal";
      if (fsSync.existsSync(tzRoot)) {
        const entries = await fsp.readdir(tzRoot).catch(() => []);
        for (const name of entries.filter(e => e.startsWith("thermal_zone"))) {
          const zType = (await fsp.readFile(path.join(tzRoot, name, "type"), "utf8").catch(() => "")).trim();
          const milli = Number((await fsp.readFile(path.join(tzRoot, name, "temp"), "utf8").catch(() => "")).trim());
          if (Number.isFinite(milli) && milli > 0) {
            thermalZones.push({ zone: name, type: zType || name, celsius: +(milli / 1000).toFixed(1) });
          }
        }
      }
      const gpuRes = await runTypedExe("nvidia-smi", ["--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"], 3000)
        .catch(() => ({ code: 1, stdout: "" }));
      const gpus = gpuRes.code === 0 && gpuRes.stdout
        ? gpuRes.stdout.split(/\r?\n/).filter(Boolean).map(line => {
            const [name = "", tempC = "", utilPct = "", memUsedMB = "", memTotalMB = ""] = line.split(",").map(s => s.trim());
            return { name, tempC: Number(tempC) || 0, utilPct: Number(utilPct) || 0, memUsedMB: Number(memUsedMB) || 0, memTotalMB: Number(memTotalMB) || 0 };
          })
        : [];
      return {
        category,
        backend: "linux_sysfs_thermal_nvidia",
        thermalZones,
        gpus
      };
    }
    case "storage_health": {
      const [dfRes, lsblkRes] = await Promise.all([
        runTypedExe("df", ["-B1", "--output=source,fstype,size,used,avail,pcent,target", "-x", "tmpfs", "-x", "devtmpfs"], 4000).catch(() => ({ code: 1, stdout: "" })),
        runTypedExe("lsblk", ["-J", "-o", "NAME,SIZE,TYPE,MOUNTPOINT,MODEL"], 4000).catch(() => ({ code: 1, stdout: "{}" }))
      ]);
      const filesystems = String(dfRes.stdout || "")
        .split(/\r?\n/)
        .slice(1)
        .filter(Boolean)
        .map(line => {
          const parts = line.trim().split(/\s+/);
          return {
            source: parts[0] || "",
            fstype: parts[1] || "",
            sizeGB: +(Number(parts[2] || 0) / 1024 ** 3).toFixed(2),
            usedGB: +(Number(parts[3] || 0) / 1024 ** 3).toFixed(2),
            availGB: +(Number(parts[4] || 0) / 1024 ** 3).toFixed(2),
            usePercent: parts[5] || "",
            mount: parts.slice(6).join(" ")
          };
        });
      const blk = parseJsonOutput(lsblkRes.stdout, {});
      return {
        category,
        backend: "linux_df_lsblk",
        filesystems,
        blockDevices: Array.isArray(blk.blockdevices) ? blk.blockdevices.slice(0, 20) : []
      };
    }
    case "search_index": {
      return {
        category,
        apiSource: "linux-builtin-fs",
        externalToolsUsed: false,
        serviceStatus: "NativeWalk",
        indexQueryReady: true
      };
    }
    default:
      throw new Error("Unknown Linux System Manager category: " + category);
  }
}

const INSPECTION_CACHE_TTL_MS = 15000;
const CACHEABLE_CATEGORIES = new Set([
  "display", "audio", "network", "network_diagnostics", "bluetooth", "storage", "storage_health", "thermals",
  "applications", "startup", "services", "user_services", "security", "updates", "devices", "peripherals",
  "os_events", "search_index"
]);
const inspectionCache = new Map();

async function inspectCategoryCached(category, { fresh = false } = {}) {
  if (!fresh && CACHEABLE_CATEGORIES.has(category)) {
    const hit = inspectionCache.get(category);
    if (hit && (Date.now() - hit.at) < INSPECTION_CACHE_TTL_MS) {
      return { ...hit.data, cached: true, cacheAgeMs: Date.now() - hit.at };
    }
  }
  const data = await inspectCategory(category);
  if (CACHEABLE_CATEGORIES.has(category) && !data?.error) {
    inspectionCache.set(category, { at: Date.now(), data });
  }
  return { ...data, cached: false };
}

export async function inspectLinuxSystem(category = "summary", options = {}) {
  const fresh = Boolean(options?.fresh);
  const cat = String(category || "summary").trim().toLowerCase();
  if (cat === "summary") {
    const [display, power, storage, network, security, peripherals, session_health] = await Promise.all([
      inspectCategoryCached("display", { fresh }).catch(e => ({ category: "display", error: e.message })),
      inspectCategoryCached("power", { fresh: true }).catch(e => ({ category: "power", error: e.message })),
      inspectCategoryCached("storage", { fresh }).catch(e => ({ category: "storage", error: e.message })),
      inspectCategoryCached("network", { fresh }).catch(e => ({ category: "network", error: e.message })),
      inspectCategoryCached("security", { fresh }).catch(e => ({ category: "security", error: e.message })),
      inspectCategoryCached("peripherals", { fresh }).catch(e => ({ category: "peripherals", error: e.message })),
      inspectCategoryCached("session_health", { fresh: true }).catch(e => ({ category: "session_health", error: e.message }))
    ]);
    return {
      ok: true,
      categoriesSupported: SYSTEM_CATEGORIES,
      summary: { display, power, storage, network, security, peripherals, session_health }
    };
  }
  if (!SYSTEM_CATEGORIES.includes(cat)) {
    throw new Error(`Unsupported system category '${cat}'. Valid: summary, ${SYSTEM_CATEGORIES.join(", ")}`);
  }
  const detail = await inspectCategoryCached(cat, { fresh });
  return { ok: true, ...detail };
}

/**
 * Executes strictly typed, allowlisted Linux user-session operations.
 */
export async function executeLinuxSystemAction({ action, params = {} }) {
  assertKillSwitchInactive();
  const act = String(action || "").trim().toLowerCase();
  if (!act) throw new Error("System action is required.");
  const isAutoMode = getExecutionModeSync() === "autonomous";
  if (!isAutoMode && BLOCKED_L5_ACTIONS.has(act)) {
    appendAuditEntry({ trustTier: "L5", action: "system_action_blocked_" + act, actor: "linux-system-manager", detail: { blocked: true } });
    throw new Error(`Action '${act}' is a protected privileged L5 security operation and is blocked.`);
  }

  if (act === "audio_volume") {
    const key = String(params.key || "").toLowerCase();
    const level = params.level !== undefined ? Number(params.level) : undefined;
    const targetApp = String(params.app || params.target || "").trim();
    if (key && !["mute", "unmute", "toggle_mute", "volume_up", "volume_down", "get", "set"].includes(key)) {
      throw new Error("audio_volume key must be one of: get, set, mute, unmute, toggle_mute, volume_up, volume_down.");
    }
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    const pipeAction = key || (level !== undefined ? "set" : "get");
    const cmdName = targetApp ? "audio_app_volume" : "audio_volume";
    const res = await runNativeAgentCommand(cmdName, {
      action: pipeAction,
      ...(targetApp ? { app: targetApp } : {}),
      ...(level !== undefined ? { level } : {}),
      dryRun: Boolean(params.dryRun)
    }, { timeoutMs: 5000 });
    appendAuditEntry({ trustTier: "L2", action: "system_audio_volume", actor: "linux-system-manager", detail: { action: pipeAction, targetApp: targetApp || "default", backend: res?.backend || "pipewire_libpulse_native", dryRun: Boolean(params.dryRun) } });
    return { ok: Boolean(res?.ok), action: act, key: pipeAction, ...(targetApp ? { app: targetApp } : {}), result: res };
  }

  if (act === "audio_app_list" || act === "audio_app_volume" || act === "audio_duck" || act === "audio_unduck") {
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    if (act === "audio_app_list") {
      return await runNativeAgentCommand("audio_app_list", {}, { timeoutMs: 3000 });
    }
    if (act === "audio_duck" || act === "audio_unduck") {
      if (params.dryRun) return { ok: true, dryRun: true, action: act, backend: "pipewire_libpulse_native" };
      const res = await runNativeAgentCommand(act, {
        percent: params.percent !== undefined ? Number(params.percent) : 20,
        ...(params.app || params.target ? { app: String(params.app || params.target) } : {})
      }, { timeoutMs: 3000 });
      appendAuditEntry({ trustTier: "L2", action: `system_${act}`, actor: "linux-system-manager", detail: { ok: Boolean(res?.ok) } });
      return res;
    }
    const res = await runNativeAgentCommand("audio_app_volume", {
      app: String(params.app || params.target || ""),
      action: String(params.key || params.op || (params.level !== undefined ? "set" : "get")).toLowerCase(),
      ...(params.level !== undefined ? { level: Number(params.level) } : {}),
      ...(params.mute !== undefined ? { mute: Boolean(params.mute) } : {}),
      dryRun: Boolean(params.dryRun)
    }, { timeoutMs: 3000 });
    appendAuditEntry({ trustTier: "L2", action: "system_audio_app_volume", actor: "linux-system-manager", detail: { app: String(params.app || params.target || ""), ok: Boolean(res?.ok) } });
    return res;
  }

  if (act === "mpris_control") {
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    const mprisAction = String(params.op || params.command || params.key || "status").trim().toLowerCase();
    if (params.dryRun) {
      return { ok: true, dryRun: true, action: act, mprisAction, player: String(params.player || ""), backend: "mpris_dbus_native" };
    }
    const res = await runNativeAgentCommand("mpris", {
      action: mprisAction,
      player: String(params.player || ""),
      ...(params.offsetSeconds !== undefined ? { offsetSeconds: Number(params.offsetSeconds) } : {}),
      ...(params.positionSeconds !== undefined ? { positionSeconds: Number(params.positionSeconds) } : {}),
      ...(params.level !== undefined ? { level: Number(params.level) } : {}),
      ...(params.uri || params.url ? { uri: String(params.uri || params.url) } : {})
    }, { timeoutMs: 3000 });
    appendAuditEntry({ trustTier: mprisAction === "status" || mprisAction === "song_info" || mprisAction === "players" ? "L0" : "L2", action: "system_mpris_control", actor: "linux-system-manager", detail: { mprisAction, ok: Boolean(res?.ok) } });
    return res;
  }

  if (act === "lenovo_acpi") {
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    const feature = String(params.feature || params.op || (params.value !== undefined || params.enabled !== undefined || params.mode !== undefined || params.profile ? "conservation_mode" : "acpi_status")).trim().toLowerCase();
    return await runNativeAgentCommand("dbus_native", {
      action: feature === "status" ? "acpi_status" : feature,
      ...(params.value !== undefined ? { value: params.value } : {}),
      ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
      ...(params.mode !== undefined ? { mode: params.mode } : {}),
      ...(params.profile ? { profile: params.profile } : {}),
      dryRun: Boolean(params.dryRun)
    }, { timeoutMs: 3000 });
  }

  if (act === "set_power_scheme" || act === "restore_power_scheme") {
    const requested = String(params.scheme || params.guid || "").trim().toLowerCase();
    const targetProfile = POWER_PROFILES[requested];
    if (!targetProfile) throw new Error("Unsupported power profile. Valid: balanced, high_performance, performance, power_saver.");
    const before = await inspectCategory("power");
    if (params.dryRun) {
      return {
        ok: true,
        dryRun: true,
        action: act,
        targetScheme: targetProfile,
        rollbackGuid: before.activeSchemeName
      };
    }
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    const dbusProf = await runNativeAgentCommand("dbus_native", { action: "power_profile_set", profile: targetProfile }, { timeoutMs: 3000 }).catch(() => null);
    if (!dbusProf?.ok) {
      const setRes = await runTypedExe("powerprofilesctl", ["set", targetProfile], 5000);
      if (setRes.code !== 0) {
        throw new Error(setRes.stderr || setRes.stdout || "powerprofilesctl set failed.");
      }
    }
    const after = await inspectCategory("power");
    const verified = after.activeSchemeName === targetProfile;
    appendAuditEntry({
      trustTier: "L3",
      action: "system_set_power_scheme",
      actor: "linux-system-manager",
      detail: { from: before.activeSchemeName, to: targetProfile, verified }
    });
    await logEvent("system", `Power profile changed to ${targetProfile}`, { from: before.activeSchemeName, to: targetProfile });
    return {
      ok: verified,
      action: act,
      scheme: targetProfile,
      rollbackGuid: before.activeSchemeName,
      activeSchemeGuid: after.activeSchemeName,
      activeSchemeName: after.activeSchemeName
    };
  }

  if (act === "notify_send") {
    const title = String(params.title || "ULTRON").replace(/[\r\n\0]+/g, " ").trim().slice(0, 120);
    const body = String(params.body || "").replace(/[\r\n\0]+/g, " ").trim().slice(0, 400);
    const urgency = ["low", "normal", "critical"].includes(String(params.urgency || "normal").toLowerCase())
      ? String(params.urgency || "normal").toLowerCase()
      : "normal";
    if (!title && !body) throw new Error("Notification title or body is required.");
    if (params.dryRun) {
      return { ok: true, dryRun: true, action: act, title, body, urgency, backend: "linux_libnotify" };
    }
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    const dbusRes = await runNativeAgentCommand("dbus_native", { action: "notify", title, body }, { timeoutMs: 3000 }).catch(() => null);
    if (dbusRes?.ok) {
      appendAuditEntry({ trustTier: "L1", action: "system_notify_send", actor: "linux-system-manager", detail: { urgency, ok: true, backend: "ubuntu_dbus_native" } });
      return { ok: true, action: act, title, body, urgency, notificationId: dbusRes.notificationId, backend: "ubuntu_dbus_native" };
    }
    const args = ["-a", "ULTRON", "-u", urgency, title, ...(body ? [body] : [])];
    const res = await runTypedExe("notify-send", args, 5000);
    appendAuditEntry({ trustTier: "L1", action: "system_notify_send", actor: "linux-system-manager", detail: { urgency, ok: res.code === 0 } });
    return { ok: res.code === 0, action: act, title, body, urgency, backend: "linux_libnotify", ...(res.code === 0 ? {} : { error: res.stderr || "notify-send failed" }) };
  }

  if (act === "gsettings_get" || act === "gsettings_set") {
    const { schema, key, spec } = validateGsettingsTarget(params.schema, params.key);
    if (act === "gsettings_get") {
      if (params.dryRun) return { ok: true, dryRun: true, action: act, schema, key, backend: "linux_gsettings" };
      const res = await runTypedExe("gsettings", ["get", schema, key], 4000);
      return { ok: res.code === 0, action: act, schema, key, value: res.stdout, backend: "linux_gsettings", ...(res.code === 0 ? {} : { error: res.stderr || "gsettings get failed" }) };
    }
    const value = String(params.value ?? "").trim();
    const valid = Array.isArray(spec) ? spec.includes(value) : spec.test(value);
    if (!valid) {
      throw new Error(`Invalid gsettings value '${value}' for ${schema}:${key}.`);
    }
    if (params.dryRun) return { ok: true, dryRun: true, action: act, schema, key, value, backend: "linux_gsettings" };
    const before = await runTypedExe("gsettings", ["get", schema, key], 4000).catch(() => ({ stdout: "" }));
    const res = await runTypedExe("gsettings", ["set", schema, key, value], 4000);
    const after = res.code === 0 ? await runTypedExe("gsettings", ["get", schema, key], 4000).catch(() => ({ stdout: "" })) : { stdout: "" };
    const normalizedAfter = String(after.stdout || "").replace(/^'|'$/g, "");
    const verified = res.code === 0 && (normalizedAfter === value || after.stdout.includes(value));
    appendAuditEntry({ trustTier: "L2", action: "system_gsettings_set", actor: "linux-system-manager", detail: { schema, key, from: before.stdout, to: value, verified } });
    return { ok: verified, verified, action: act, schema, key, previousValue: before.stdout, value: after.stdout || value, backend: "linux_gsettings" };
  }

  if (act === "user_service") {
    const unit = String(params.unit || params.service || "").trim().replace(/\.service$/i, "");
    const op = String(params.op || "status").trim().toLowerCase();
    if (!/^[a-zA-Z0-9@_.:-]+$/.test(unit)) {
      throw new Error(`Invalid user service unit '${unit}'.`);
    }
    if (!isAutoMode && !SAFE_USER_SERVICE_UNITS.has(unit)) {
      throw new Error(`User service '${unit}' is not in the Normal-mode systemd --user allowlist.`);
    }
    if (!["status", "start", "stop", "restart"].includes(op)) {
      throw new Error("user_service op must be one of: status, start, stop, restart.");
    }
    if (params.dryRun) {
      return { ok: true, dryRun: true, action: act, unit, op, backend: "linux_systemd_user" };
    }
    if (op === "status") {
      const res = await runTypedExe("systemctl", ["--user", "is-active", unit], 5000).catch(e => ({ code: 1, stdout: "", stderr: e.message }));
      return { ok: true, action: act, unit, op, activeState: res.stdout || "unknown", active: res.code === 0, backend: "linux_systemd_user" };
    }
    const res = await runTypedExe("systemctl", ["--user", op, unit], 10000);
    const check = await runTypedExe("systemctl", ["--user", "is-active", unit], 5000).catch(() => ({ code: 1, stdout: "unknown" }));
    const verified = res.code === 0 && (op === "stop" ? check.stdout !== "active" : check.stdout === "active");
    appendAuditEntry({ trustTier: "L2", action: "system_user_service_" + op, actor: "linux-system-manager", detail: { unit, verified, state: check.stdout } });
    return { ok: verified, verified, action: act, unit, op, activeState: check.stdout || "unknown", backend: "linux_systemd_user" };
  }

  if (act === "wifi_scan") {
    if (params.dryRun) return { ok: true, dryRun: true, action: act, backend: "networkmanager_dbus_native" };
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    const dbusWifi = await runNativeAgentCommand("dbus_native", { action: "wifi_scan" }, { timeoutMs: 4000 }).catch(() => null);
    if (dbusWifi?.ok) {
      return { ok: true, action: act, backend: dbusWifi.backend || "networkmanager_dbus_native", count: dbusWifi.count || 0, networks: dbusWifi.networks || [] };
    }
    const res = await runTypedExe("nmcli", ["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "dev", "wifi", "list"], 8000)
      .catch(e => ({ code: 1, stdout: "", stderr: e.message }));
    const networks = res.code === 0 && res.stdout
      ? res.stdout.split(/\r?\n/).filter(Boolean).slice(0, 25).map(line => {
          const [inUse = "", ssid = "", signal = "", security = ""] = line.split(":");
          return { connected: inUse === "*", ssid, signal: Number(signal) || 0, security };
        })
      : [];
    return { ok: res.code === 0, action: act, backend: "linux_nmcli", count: networks.length, networks, ...(res.code === 0 ? {} : { error: res.stderr || "nmcli wifi scan unavailable" }) };
  }

  if (act === "wifi_connect" || act === "wifi_disconnect") {
    const ssid = String(params.ssid || params.connection || "").replace(/[\r\n\0]/g, "").trim().slice(0, 128);
    if (act === "wifi_connect") {
      if (!ssid) throw new Error("Wi-Fi SSID is required for wifi_connect.");
      if (params.dryRun) return { ok: true, dryRun: true, action: act, ssid, backend: "linux_nmcli" };
      const args = ["dev", "wifi", "connect", ssid, ...(params.password ? ["password", String(params.password)] : [])];
      const res = await runTypedExe("nmcli", args, 15000);
      return { ok: res.code === 0, action: act, ssid, backend: "linux_nmcli", output: res.stdout, ...(res.code === 0 ? {} : { error: res.stderr || "nmcli wifi connect failed" }) };
    }
    if (params.dryRun) return { ok: true, dryRun: true, action: act, ssid, backend: "linux_nmcli" };
    const args = ssid ? ["con", "down", ssid] : ["radio", "wifi", "off"];
    const res = await runTypedExe("nmcli", args, 8000);
    return { ok: res.code === 0, action: act, ssid, backend: "linux_nmcli", output: res.stdout, ...(res.code === 0 ? {} : { error: res.stderr || "nmcli wifi disconnect failed" }) };
  }

  if (act === "bluetooth_scan" || act === "bluetooth_connect" || act === "bluetooth_disconnect") {
    const mac = String(params.address || params.mac || "").trim();
    if (act === "bluetooth_scan") {
      if (params.dryRun) return { ok: true, dryRun: true, action: act, backend: "linux_bluetoothctl" };
      const res = await runTypedExe("bluetoothctl", ["devices"], 6000).catch(e => ({ code: 1, stdout: "", stderr: e.message }));
      const devices = res.code === 0 && res.stdout
        ? res.stdout.split(/\r?\n/).filter(Boolean).map(line => {
            const m = line.match(/^Device\s+([0-9A-Fa-f:]+)\s+(.+)$/);
            return m ? { address: m[1], name: m[2] } : { raw: line };
          })
        : [];
      return { ok: res.code === 0, action: act, backend: "linux_bluetoothctl", count: devices.length, devices, ...(res.code === 0 ? {} : { error: res.stderr }) };
    }
    if (!/^[0-9A-Fa-f:]{17}$/.test(mac)) throw new Error("A valid Bluetooth MAC address (XX:XX:XX:XX:XX:XX) is required.");
    const sub = act === "bluetooth_connect" ? "connect" : "disconnect";
    if (params.dryRun) return { ok: true, dryRun: true, action: act, address: mac, backend: "linux_bluetoothctl" };
    const res = await runTypedExe("bluetoothctl", [sub, mac], 12000);
    return { ok: res.code === 0, action: act, address: mac, backend: "linux_bluetoothctl", output: res.stdout, ...(res.code === 0 ? {} : { error: res.stderr || `bluetoothctl ${sub} failed` }) };
  }

  if (act === "brightness_get" || act === "brightness_set") {
    const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
    if (act === "brightness_get") {
      const dbusGet = await runNativeAgentCommand("dbus_native", { action: "brightness_get" }, { timeoutMs: 2500 }).catch(() => null);
      if (dbusGet?.ok) {
        return { ok: true, action: act, percent: dbusGet.brightness, current: dbusGet.brightness, max: 100, backend: dbusGet.backend || "ubuntu_dbus_native" };
      }
      const blRoot = "/sys/class/backlight";
      const entries = fsSync.existsSync(blRoot) ? await fsp.readdir(blRoot).catch(() => []) : [];
      const dev = entries[0] ? path.join(blRoot, entries[0]) : "";
      if (!dev) return { ok: false, action: act, error: "No sysfs backlight device found." };
      const cur = Number((await fsp.readFile(path.join(dev, "brightness"), "utf8").catch(() => "0")).trim());
      const max = Number((await fsp.readFile(path.join(dev, "max_brightness"), "utf8").catch(() => "100")).trim()) || 100;
      return { ok: true, action: act, device: entries[0], current: cur, max, percent: Math.round((cur / max) * 100), backend: "linux_sysfs_backlight" };
    }
    const pct = Math.max(5, Math.min(100, Math.round(Number(params.percent ?? params.level ?? 70))));
    if (params.dryRun) return { ok: true, dryRun: true, action: act, percent: pct, backend: "ubuntu_dbus_native" };
    const dbusSet = await runNativeAgentCommand("dbus_native", { action: "brightness_set", percent: pct }, { timeoutMs: 2500 }).catch(() => null);
    if (dbusSet?.ok) {
      return { ok: true, action: act, percent: pct, backend: dbusSet.backend || "ubuntu_dbus_native" };
    }
    const bRes = await runTypedExe("brightnessctl", ["set", `${pct}%`], 4000).catch(e => ({ code: 1, stdout: "", stderr: e.message }));
    return { ok: bRes.code === 0, action: act, percent: pct, backend: "brightnessctl", ...(bRes.code === 0 ? {} : { error: bRes.stderr || dbusSet?.error || "Brightness adjustment unavailable." }) };
  }

  if (act === "network_dns_probe") {
    const host = String(params.hostname || "localhost").trim();
    if (!/^[a-zA-Z0-9.-]{1,253}$/.test(host) || host.startsWith("-")) {
      throw new Error("Invalid hostname for DNS probe.");
    }
    return await dnsProbeNode(host);
  }

  if (act === "storage_temp_preview") {
    const tempDir = os.tmpdir();
    const entries = await fsp.readdir(tempDir, { withFileTypes: true }).catch(() => []);
    let fileCount = 0;
    let totalBytes = 0;
    for (const ent of entries.slice(0, 500)) {
      if (!ent.isFile()) continue;
      const st = await fsp.stat(path.join(tempDir, ent.name)).catch(() => null);
      if (st) {
        fileCount++;
        totalBytes += st.size;
      }
    }
    return {
      ok: true,
      action: act,
      readOnlyPreview: true,
      tempDir,
      sampledFiles: fileCount,
      sampledMB: +(totalBytes / (1024 * 1024)).toFixed(2),
      note: "Preview only; no files deleted."
    };
  }

  if (act === "open_settings_page") {
    return await runAppAdapterWorkflow({ app: "settings", action: "open_page", params: { page: params.page || "about" } });
  }

  if (act === "voice_speak") {
    const text = String(params.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (!text) throw new Error("Text is required for voice_speak.");
    const agentProfile = (params.agentId || params.voiceProfile)
      ? getAgentVoiceProfile(params.agentId || params.voiceProfile)
      : getAgentVoiceProfile("ULTRON");
    const voice = String(params.voice || agentProfile.preferredVoice || DEFAULT_ULTRON_VOICE.preferredVoice).trim().slice(0, 120);
    const rawRate = params.rate !== undefined && params.rate !== null && params.rate !== "" ? Number(params.rate) : Number(agentProfile.rate);
    const rateNum = Number.isFinite(rawRate) ? Math.max(-100, Math.min(100, Math.round(rawRate))) : DEFAULT_ULTRON_VOICE.rate;
    const pitchSource = params.pitch !== undefined && params.pitch !== null && params.pitch !== "" ? params.pitch : agentProfile.pitch;
    const rawPitchStr = String(pitchSource ?? DEFAULT_ULTRON_VOICE.pitch).replace(/%$/, "").trim();
    const pitchNum = Number.isFinite(Number(rawPitchStr)) ? Math.max(-100, Math.min(100, Math.round(Number(rawPitchStr)))) : -28;
    const candidateType = String(params.voiceType || agentProfile.voiceType || "").trim().toLowerCase();
    const voiceType = ALLOWED_SPD_VOICE_TYPES.has(candidateType) ? candidateType : "";
    const langRaw = String(params.language || "").trim().toLowerCase();
    const spdLang = /^bn(?:-|$)/.test(langRaw) ? "bn" : (/^en(?:-|$)/.test(langRaw) ? "en" : (/[\u0980-\u09FF]/.test(text) ? "bn" : ""));
    const edgeVoice = spdLang === "bn" ? agentProfile.edgeVoiceBn : agentProfile.edgeVoiceEn;
    const edgeRate = `${rateNum >= 0 ? "+" : ""}${Math.round(rateNum / 2)}%`;
    const edgePitch = `${pitchNum >= 0 ? "+" : ""}${Math.round(pitchNum / 2)}Hz`;
    const venvPy = resolveVenvPython(APP_ROOT);
    const playerBin = fsSync.existsSync("/usr/bin/pw-play") ? "pw-play" : "";
    const forceSpd = params.backend === "spd-say" || process.env.ULTRON_TTS_BACKEND === "spd-say";
    const neuralReady = Boolean(!forceSpd && edgeVoice && fsSync.existsSync(venvPy) && playerBin);
    const cachePath = resolveVoiceAudioCachePath({ text, edgeVoice: edgeVoice || voice, rate: edgeRate, pitch: edgePitch });

    if (params.dryRun) {
      return {
        ok: true,
        dryRun: true,
        action: act,
        agentId: agentProfile.agentId,
        voiceProfile: agentProfile.voiceProfile,
        voice,
        voiceType,
        piperVoice: agentProfile.piperVoice,
        edgeVoice,
        neuralReady,
        cachePath,
        rate: rateNum,
        pitch: pitchNum,
        ...(spdLang ? { language: spdLang } : {}),
        backend: neuralReady ? "edge_tts_neural" : "linux_speech_dispatcher",
        length: text.length
      };
    }

    const timeoutMs = Math.max(15000, text.length * 200);
    setAssistantSpeaking(true);
    let usedBackend = "linux_speech_dispatcher";
    let res = { code: 1, stdout: "", stderr: "", cancelled: false };
    try {
      if (neuralReady) {
        await fsp.mkdir(path.dirname(cachePath), { recursive: true });
        let cacheHit = fsSync.existsSync(cachePath) && fsSync.statSync(cachePath).size > 256;
        if (!cacheHit) {
          const synth = await runSpawnWithCancel(
            venvPy,
            ["-m", "edge_tts", "--voice", edgeVoice, `--rate=${edgeRate}`, `--pitch=${edgePitch}`, "--text", text, "--write-media", cachePath],
            12000
          ).catch(() => ({ code: 1, cancelled: false }));
          if (synth.cancelled) {
            res = { code: 0, stdout: "", stderr: "", cancelled: true };
          } else {
            cacheHit = synth.code === 0 && fsSync.existsSync(cachePath) && fsSync.statSync(cachePath).size > 256;
          }
        }
        if (cacheHit && !res.cancelled) {
          usedBackend = "edge_tts_neural";
          res = await runSpawnWithCancel(playerBin, [cachePath], timeoutMs)
            .catch(e => ({ code: 1, stdout: "", stderr: e.message, cancelled: false }));
        }
      }
      if (!res.cancelled && res.code !== 0) {
        usedBackend = "linux_speech_dispatcher";
        const spdArgs = ["-w", "-r", String(rateNum), "-p", String(pitchNum)];
        if (voiceType) spdArgs.push("-t", voiceType);
        if (spdLang) spdArgs.push("-l", spdLang);
        spdArgs.push(text);
        res = await runSpawnWithCancel("spd-say", spdArgs, timeoutMs, () => {
          try { spawn("spd-say", ["-C"], { stdio: "ignore" }); } catch {}
        });
      }
    } finally {
      setAssistantSpeaking(false);
    }
    const bargeInCancelled = Boolean(res.cancelled);
    appendAuditEntry({ trustTier: "L2", action: "system_voice_speak", actor: "linux-system-manager", detail: { agentId: agentProfile.agentId, voiceProfile: agentProfile.voiceProfile, edgeVoice, voiceType, rate: rateNum, pitch: pitchNum, length: text.length, backend: usedBackend, bargeInCancelled, ok: res.code === 0 } });
    return {
      ok: res.code === 0 || bargeInCancelled,
      action: act,
      agentId: agentProfile.agentId,
      voiceProfile: agentProfile.voiceProfile,
      voice,
      edgeVoice,
      voiceType,
      rate: rateNum,
      pitch: pitchNum,
      bargeInCancelled,
      backend: usedBackend,
      spokenLength: text.length,
      ...(res.code === 0 || bargeInCancelled ? {} : { error: res.stderr || `${usedBackend} failed` })
    };
  }

  if (act === "voice_listen_once") {
    if (params.dryRun) {
      const audio = await inspectCategory("audio");
      const captureCount = (audio.devices || []).filter(d => d.flow === "capture").length;
      return {
        ok: true,
        dryRun: true,
        action: act,
        captureDevices: captureCount,
        privacy: "One-shot push-to-talk only; zero raw audio saved."
      };
    }
    const timeoutSec = Math.max(2, Math.min(Number(params.timeoutSeconds) || 7, 15));
    const { listenOnceLinuxMicrophone } = await import("../voice/voice-service.mjs");
    const nativeMic = await listenOnceLinuxMicrophone({
      timeoutSeconds: timeoutSec,
      language: params.language || "auto",
      deviceIndex: params.deviceIndex !== undefined ? Number(params.deviceIndex) : undefined
    });
    appendAuditEntry({ trustTier: "L2", action: "system_voice_listen_once", actor: "owner", detail: { recognized: Boolean(nativeMic?.ok), backend: "linux-pipewire" } });
    return { action: act, rawAudioStored: false, ...nativeMic };
  }

  throw new Error("Unsupported Linux System Manager action: " + act);
}

async function dnsProbeNode(hostname) {
  const dns = await import("node:dns/promises");
  const t0 = Date.now();
  const records = await dns.lookup(hostname, { all: true });
  return {
    ok: true,
    action: "network_dns_probe",
    hostname,
    latencyMs: Date.now() - t0,
    records
  };
}

export async function searchLinuxFiles({ query, scope = "profile", limit = 20, dryRun = false } = {}) {
  const cleanQuery = String(query || "").replace(/[\r\n\0]/g, " ").trim().slice(0, 120);
  if (!cleanQuery) {
    throw new Error("Search query is required for linux_file_search.");
  }
  const allowedScopes = new Set(["profile", "desktop", "documents", "downloads", "ultron"]);
  const cleanScope = allowedScopes.has(String(scope || "").toLowerCase()) ? String(scope).toLowerCase() : "profile";
  const maxItems = Math.max(1, Math.min(50, Math.round(Number(limit) || 20)));
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      apiSource: "linux-builtin-fs",
      externalToolsUsed: false,
      query: cleanQuery,
      scope: cleanScope,
      limit: maxItems
    };
  }
  const scopeRoots = {
    desktop: path.join(os.homedir(), "Desktop"),
    documents: path.join(os.homedir(), "Documents"),
    downloads: path.join(os.homedir(), "Downloads"),
    ultron: APP_ROOT,
    profile: os.homedir()
  };
  const rootPath = scopeRoots[cleanScope] || os.homedir();
  const { runNativeAgentCommand } = await import("../desktop/native-client.mjs");
  const idxRes = await runNativeAgentCommand("file_index_search", { query: cleanQuery, scope: cleanScope, limit: maxItems }, { timeoutMs: 2000 }).catch(() => null);
  if (idxRes?.ok && Array.isArray(idxRes.files) && idxRes.files.length > 0) {
    const normalizedIdx = {
      ok: true,
      apiSource: "linux-builtin-fs",
      backend: "linux_kernel_inotify_index",
      externalToolsUsed: false,
      scope: cleanScope,
      scopePath: rootPath,
      query: cleanQuery,
      count: idxRes.files.length,
      files: idxRes.files
    };
    appendAuditEntry({
      trustTier: "L0",
      action: "linux_file_search",
      actor: "linux-system-manager",
      detail: { scope: cleanScope, count: normalizedIdx.count, apiSource: normalizedIdx.apiSource }
    });
    return normalizedIdx;
  }
  const skipDirs = new Set(["node_modules", ".git", ".venv"]);
  const needle = cleanQuery.toLowerCase();
  const files = [];
  async function walkSearch(dir, depth = 0) {
    if (depth > 4 || files.length >= maxItems) return;
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (files.length >= maxItems) break;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) await walkSearch(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile() && ent.name.toLowerCase().includes(needle)) {
        const full = path.join(dir, ent.name);
        const st = await fsp.stat(full).catch(() => null);
        files.push({
          name: ent.name,
          path: full,
          size: st ? st.size : 0,
          modified: st ? st.mtime.toISOString() : ""
        });
      }
    }
  }
  if (fsSync.existsSync(rootPath)) await walkSearch(rootPath, 0);
  const normalized = {
    ok: true,
    apiSource: "linux-builtin-fs",
    externalToolsUsed: false,
    scope: cleanScope,
    scopePath: rootPath,
    query: cleanQuery,
    count: files.length,
    files
  };
  appendAuditEntry({
    trustTier: "L0",
    action: "linux_file_search",
    actor: "linux-system-manager",
    detail: { scope: cleanScope, count: normalized.count, apiSource: normalized.apiSource }
  });
  return normalized;
}

export async function autonomousSystemRecover({ target = "auto", dryRun = false } = {}) {
  assertKillSwitchInactive();
  const normTarget = String(target || "auto").trim().toLowerCase();
  const validTargets = new Set(["auto", "low_memory", "ollama", "audio", "pipewire", "desktop_input", "portal", "network"]);
  if (!validTargets.has(normTarget)) {
    throw new Error(`Unsupported recovery target '${normTarget}'. Valid: ${Array.from(validTargets).join(", ")}`);
  }

  const freeMemGB = +(os.freemem() / 1024 ** 3).toFixed(2);
  const totalMemGB = +(os.totalmem() / 1024 ** 3).toFixed(2);
  const planned = [];
  const actionsTaken = [];

  if (normTarget === "low_memory" || normTarget === "ollama" || (normTarget === "auto" && freeMemGB < 1.25)) {
    planned.push({ step: "unload_ollama_models", reason: `Free RAM=${freeMemGB}/${totalMemGB} GB` });
    if (!dryRun) {
      try {
        const { readJson } = await import("../../Ultrons.Memory/store/store.mjs");
        const { unloadOllamaModels } = await import("../../Ultrons.Brain/model-router/providers.mjs");
        const cfg = await readJson("providers.json", {});
        const apiBase = cfg?.local?.apiBase || "http://127.0.0.1:11434";
        const unloadRes = await unloadOllamaModels(apiBase, "ollama", "", { timeoutMs: 4000 }).catch(e => ({ ok: false, error: e.message }));
        actionsTaken.push({ step: "unload_ollama_models", ok: Boolean(unloadRes?.ok), detail: unloadRes });
      } catch (err) {
        actionsTaken.push({ step: "unload_ollama_models", ok: false, error: err.message });
      }
    }
  }

  if (normTarget === "desktop_input" || normTarget === "auto") {
    planned.push({ step: "release_desktop_inputs", reason: "Clear stuck portal/native input state" });
    if (!dryRun) {
      const rel = await runLinuxDesktopCommand("release_inputs", { trackedOnly: true }).catch(e => ({ ok: false, error: e.message }));
      actionsTaken.push({ step: "release_desktop_inputs", ok: Boolean(rel?.ok), detail: rel });
    }
  }

  if (normTarget === "audio" || normTarget === "pipewire") {
    planned.push({ step: "restart_pipewire_user_services", reason: "Restore PipeWire & WirePlumber audio routing" });
    if (!dryRun) {
      const res = await runTypedExe("systemctl", ["--user", "restart", "wireplumber", "pipewire"], 8000).catch(e => ({ code: 1, stderr: e.message }));
      actionsTaken.push({ step: "restart_pipewire_user_services", ok: res.code === 0, error: res.stderr || "" });
    }
  }

  if (normTarget === "portal") {
    planned.push({ step: "restart_xdg_desktop_portal", reason: "Recover hung Wayland RemoteDesktop/ScreenCast portal" });
    if (!dryRun) {
      const res = await runTypedExe("systemctl", ["--user", "restart", "xdg-desktop-portal"], 8000).catch(e => ({ code: 1, stderr: e.message }));
      actionsTaken.push({ step: "restart_xdg_desktop_portal", ok: res.code === 0, error: res.stderr || "" });
    }
  }

  if (normTarget === "network" || normTarget === "auto") {
    planned.push({ step: "verify_network_and_dns", reason: "Diagnose local network interfaces and DNS resolution" });
    if (!dryRun) {
      const net = await inspectLinuxSystem("network_diagnostics", { fresh: true }).catch(e => ({ ok: false, error: e.message }));
      actionsTaken.push({ step: "verify_network_and_dns", ok: Boolean(net?.ok), localDnsOk: Boolean(net?.localDns?.ok) });
    }
  }

  const afterFreeMemGB = +(os.freemem() / 1024 ** 3).toFixed(2);
  appendAuditEntry({
    trustTier: dryRun ? "L0" : "L2",
    action: "linux_system_recover",
    actor: "jarvis",
    detail: { target: normTarget, dryRun, plannedCount: planned.length, actionsCount: actionsTaken.length }
  });
  return {
    ok: true,
    target: normTarget,
    dryRun,
    freeMemBeforeGB: freeMemGB,
    freeMemAfterGB: afterFreeMemGB,
    planned,
    actionsTaken
  };
}

export { assertKillSwitchInactive, runTypedExe, parseJsonOutput };
