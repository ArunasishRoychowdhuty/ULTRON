import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, logEvent } from "../ultron-memory/store.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";
import { runWindowsDesktopCommand } from "../ultron-tools/native-and-agy.mjs";
import { runAppAdapterWorkflow } from "../ultron-app-adapters/adapters.mjs";

export const SYSTEM_CATEGORIES = Object.freeze([
  "display",
  "audio",
  "network",
  "bluetooth",
  "power",
  "storage",
  "applications",
  "startup",
  "services",
  "security",
  "updates",
  "devices",
  "peripherals",
  "session_health",
  "os_events",
  "search_index"
]);

export const DEFAULT_ULTRON_VOICE = Object.freeze({
  preferredVoice: "Microsoft David Desktop",
  rate: -1,
  pitch: "-22%"
});

const POWER_SCHEMES = Object.freeze({
  balanced: "381b4222-f694-41f0-9685-ff5bb260df2e",
  high_performance: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
  power_saver: "a1841308-3541-4fab-bc81-f71556f20b4a"
});

const BLOCKED_L5_ACTIONS = new Set([
  "disable_defender",
  "disable_firewall",
  "modify_service",
  "edit_registry",
  "uninstall_app",
  "install_driver",
  "create_user",
  "elevate_uac"
]);

function assertKillSwitchInactive() {
  if (fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"))) {
    throw new Error("ULTRON emergency kill-switch is active; system actions are blocked.");
  }
}

/**
 * Runs a static, hardcoded PowerShell/CIM inspection script without string interpolation of user input.
 */
function runTypedPs(script, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(new Error("Windows System Manager is only supported on Windows."));
      return;
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    );
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("System Manager query timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    child.stdout.on("data", d => { out += d.toString(); });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("error", e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !out.trim()) {
        reject(new Error(err.trim() || "PowerShell exited with code " + code));
        return;
      }
      resolve({ code, stdout: out.trim(), stderr: err.trim() });
    });
  });
}

function runTypedExe(exe, args = [], timeoutMs = 10000, extraEnv = null) {
  return new Promise((resolve, reject) => {
    const spawnOpts = { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };
    if (extraEnv && typeof extraEnv === "object") {
      spawnOpts.env = { ...process.env, ...extraEnv };
    }
    const child = spawn(exe, args, spawnOpts);
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(exe + " timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    child.stdout.on("data", d => { out += d.toString(); });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("error", e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: out.trim(), stderr: err.trim() });
    });
  });
}

function parseJsonOutput(raw, fallback = []) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

async function inspectCategory(category) {
  switch (category) {
    case "display": {
      const [metrics, ps] = await Promise.all([
        runWindowsDesktopCommand("metrics").catch(() => ({})),
        runTypedPs(
          "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate,Status | ConvertTo-Json -Compress"
        )
      ]);
      const data = parseJsonOutput(ps.stdout, []);
      return {
        category,
        screenWidth: metrics.screenWidth || 0,
        screenHeight: metrics.screenHeight || 0,
        adapters: Array.isArray(data) ? data : [data]
      };
    }
    case "audio": {
      const ps = await runTypedPs(
        "Get-CimInstance Win32_SoundDevice | Select-Object Name,Manufacturer,Status,DeviceID | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, devices: Array.isArray(data) ? data : [data] };
    }
    case "network": {
      const ps = await runTypedPs(
        "Get-NetAdapter | Select-Object -First 15 Name,InterfaceDescription,Status,LinkSpeed,MacAddress | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, adapters: Array.isArray(data) ? data : [data] };
    }
    case "bluetooth": {
      const ps = await runTypedPs(
        "Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue | Select-Object -First 25 FriendlyName,Status,InstanceId | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, devices: Array.isArray(data) ? data : (data ? [data] : []) };
    }
    case "power": {
      const [nativePower, scheme] = await Promise.all([
        runWindowsDesktopCommand("power").catch(e => ({ ok: false, error: e.message })),
        runTypedExe("powercfg.exe", ["/getactivescheme"], 5000).catch(() => ({ code: 1, stdout: "" }))
      ]);
      const m = (scheme.stdout || "").match(/([0-9a-fA-F-]{36})\s+\(([^)]+)\)/);
      return {
        category,
        telemetry: nativePower,
        activeSchemeGuid: m ? m[1] : "",
        activeSchemeName: m ? m[2] : scheme.stdout
      };
    }
    case "storage": {
      const letters = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");
      const probed = await Promise.all(letters.map(async letter => {
        const rootPath = `${letter}:\\`;
        try {
          const st = await fsp.statfs(rootPath);
          const totalBytes = Number(st.blocks || 0) * Number(st.bsize || 0);
          if (totalBytes <= 0) return null;
          const freeBytes = Number(st.bavail ?? st.bfree ?? 0) * Number(st.bsize || 0);
          return {
            DeviceID: `${letter}:`,
            VolumeName: "",
            SizeGB: +(totalBytes / 1024 ** 3).toFixed(2),
            FreeGB: +(freeBytes / 1024 ** 3).toFixed(2),
            fastPath: "node_statfs"
          };
        } catch {
          return null;
        }
      }));
      const volumes = probed.filter(Boolean);
      if (volumes.length) {
        return { category, volumes };
      }
      const ps = await runTypedPs(
        "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,VolumeName,@{N='SizeGB';E={[math]::Round($_.Size/1GB,2)}},@{N='FreeGB';E={[math]::Round($_.FreeSpace/1GB,2)}} | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, volumes: Array.isArray(data) ? data : [data] };
    }
    case "applications": {
      const ps = await runTypedPs(
        "$paths=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); Get-ItemProperty $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | Select-Object -First 40 DisplayName,DisplayVersion,Publisher | Sort-Object DisplayName | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, count: Array.isArray(data) ? data.length : 1, apps: Array.isArray(data) ? data : [data] };
    }
    case "startup": {
      const ps = await runTypedPs(
        "$cmds = Get-CimInstance Win32_StartupCommand | Select-Object Name,Command,Location,User; $tasks = Get-ScheduledTask -TaskName 'ULTRON*' -ErrorAction SilentlyContinue | Select-Object TaskName,State; @{commands=@($cmds);ultronTasks=@($tasks)} | ConvertTo-Json -Compress"
      );
      return { category, ...parseJsonOutput(ps.stdout, { commands: [], ultronTasks: [] }) };
    }
    case "services": {
      const ps = await runTypedPs(
        "Get-Service | Where-Object { $_.Status -eq 'Running' } | Select-Object -First 40 Name,DisplayName,Status,StartType | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, runningSampleCount: Array.isArray(data) ? data.length : 1, services: Array.isArray(data) ? data : [data] };
    }
    case "security": {
      const ps = await runTypedPs(
        "$fw = Get-NetFirewallProfile -ErrorAction SilentlyContinue | Select-Object Name,Enabled; $def = $null; try { $def = Get-MpComputerStatus -ErrorAction Stop | Select-Object AntivirusEnabled,RealTimeProtectionEnabled,IoavProtectionEnabled,AntispywareEnabled } catch {}; @{firewall=@($fw);defender=$def} | ConvertTo-Json -Compress"
      );
      return { category, readOnlyNotice: "Security controls cannot be disabled by ULTRON.", ...parseJsonOutput(ps.stdout, { firewall: [], defender: null }) };
    }
    case "updates": {
      const ps = await runTypedPs(
        "Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 15 HotFixID,Description,InstalledOn | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, recentHotfixes: Array.isArray(data) ? data : (data ? [data] : []) };
    }
    case "devices": {
      const nativeDrv = await runWindowsDesktopCommand("hardware_drivers", { filter: "all", maxDevices: 120 }).catch(() => null);
      if (nativeDrv?.ok && Array.isArray(nativeDrv.devices) && nativeDrv.devices.length) {
        return { category, source: nativeDrv.backend || "win32_setupapi_cfgmgr32", count: nativeDrv.count, devices: nativeDrv.devices };
      }
      const ps = await runTypedPs(
        "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Select-Object -First 40 Class,FriendlyName,Status,Problem | ConvertTo-Json -Compress"
      );
      const data = parseJsonOutput(ps.stdout, []);
      return { category, devices: Array.isArray(data) ? data : (data ? [data] : []) };
    }
    case "peripherals": {
      const [nativeCams, nativeAudio, nativeHid, ps] = await Promise.all([
        runWindowsDesktopCommand("camera_devices").catch(() => null),
        runWindowsDesktopCommand("audio_devices", { flow: "all" }).catch(() => null),
        runWindowsDesktopCommand("hardware_drivers", { filter: "hid", maxDevices: 40 }).catch(() => null),
        runTypedPs(
          "Add-Type -AssemblyName System.Speech -ErrorAction SilentlyContinue; " +
          "$micConsent = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone' -ErrorAction SilentlyContinue).Value; " +
          "$camConsent = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam' -ErrorAction SilentlyContinue).Value; " +
          "$va = $null -ne (Get-Command voiceaccess.exe -ErrorAction SilentlyContinue); " +
          "$rec = 0; $tts = 0; $voices = @(); " +
          "try { $rec = ([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()).Count } catch {}; " +
          "try { $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $vs = @($s.GetInstalledVoices()); $tts = $vs.Count; $voices = @($vs | ForEach-Object { @{name=$_.VoiceInfo.Name; gender=$_.VoiceInfo.Gender.ToString(); culture=$_.VoiceInfo.Culture.Name; enabled=$_.Enabled} }); $s.Dispose() } catch {}; " +
          "@{micConsent=$micConsent;camConsent=$camConsent;voiceAccessAvailable=$va;speechRecognizers=$rec;ttsVoices=$tts;installedVoices=$voices;activeUltronVoice='Microsoft David Desktop'} | ConvertTo-Json -Compress -Depth 4"
        ).catch(() => ({ stdout: "{}" }))
      ]);
      const cameras = Array.isArray(nativeCams?.cameras) ? nativeCams.cameras : [];
      const endpoints = Array.isArray(nativeAudio?.endpoints) ? nativeAudio.endpoints : [];
      const audioEndpoints = endpoints.filter(e => e.flow === "capture").length
        ? endpoints
        : [];
      const hidDevices = Array.isArray(nativeHid?.devices) ? nativeHid.devices : [];
      const pointingDevices = hidDevices.filter(d => String(d.class || "").toLowerCase() === "mouse");
      const keyboards = hidDevices.filter(d => String(d.class || "").toLowerCase() === "keyboard");
      return {
        category,
        hardwareBackend: "win32_media_foundation_wasapi_setupapi",
        privacyPolicy: "No always-on recording or background camera capture. Voice and camera tests run only on explicit owner action.",
        cameras,
        audioEndpoints,
        pointingDevices,
        keyboards,
        ...parseJsonOutput(ps.stdout, {})
      };
    }
    case "session_health": {
      const [metrics, ps] = await Promise.all([
        runWindowsDesktopCommand("metrics").catch(() => ({})),
        runTypedPs(
          "$p = Get-Process -Id $PID; $os = Get-CimInstance Win32_OperatingSystem; @{sessionId=$p.SessionId;user=$env:USERNAME;totalGB=[math]::Round($os.TotalVisibleMemorySize/1MB,2);freeGB=[math]::Round($os.FreePhysicalMemory/1MB,2);uptimeHours=[math]::Round(((Get-Date)-$os.LastBootUpTime).TotalHours,2)} | ConvertTo-Json -Compress"
        )
      ]);
      return {
        category,
        ...parseJsonOutput(ps.stdout, {}),
        integrityLevel: metrics.integrityLevel || "unknown",
        foregroundHwnd: metrics.foregroundHwnd || 0,
        nodeRssMB: +(process.memoryUsage().rss / (1024 * 1024)).toFixed(2),
        nodeTotalMemGB: +(os.totalmem() / 1024 ** 3).toFixed(2),
        nodeFreeMemGB: +(os.freemem() / 1024 ** 3).toFixed(2)
      };
    }
    case "os_events": {
      const ps = await runTypedPs(
        "$since = (Get-Date).AddHours(-2); " +
        "$events = @(Get-WinEvent -FilterHashtable @{LogName=@('System','Application'); Level=1,2; StartTime=$since} -MaxEvents 8 -ErrorAction SilentlyContinue | ForEach-Object { @{time=$_.TimeCreated.ToString('o'); log=$_.LogName; provider=$_.ProviderName; id=$_.Id; level=$_.LevelDisplayName; msg=([string]$_.Message -replace '\\s+',' ').Trim().Substring(0,[math]::Min(140,([string]$_.Message).Length))} }); " +
        "$cpu = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter \"Name='_Total'\" -ErrorAction SilentlyContinue).PercentProcessorTime; " +
        "$svcs = @(Get-Service WSearch,ULTRONPrivilegedBroker -ErrorAction SilentlyContinue | ForEach-Object { @{name=$_.Name; status=$_.Status.ToString(); startType=$_.StartType.ToString()} }); " +
        "$task = Get-ScheduledTask -TaskName 'ULTRON-AI' -ErrorAction SilentlyContinue; " +
        "$taskInfo = if ($task) { @{name=$task.TaskName; state=$task.State.ToString(); runLevel=$task.Principal.RunLevel.ToString()} } else { $null }; " +
        "$topProcs = @(Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 6 | ForEach-Object { @{name=$_.ProcessName; pid=$_.Id; ramMB=[math]::Round($_.WorkingSet64/1MB,1)} }); " +
        "@{apiSource='windows-builtin-cim-eventlog'; externalToolsUsed=$false; cpuPercent=$cpu; recentOsErrors=$events; services=$svcs; scheduledTask=$taskInfo; topProcesses=$topProcs} | ConvertTo-Json -Compress -Depth 4"
      );
      return {
        category,
        ...parseJsonOutput(ps.stdout, {
          apiSource: "windows-builtin-cim-eventlog",
          externalToolsUsed: false,
          recentOsErrors: [],
          services: [],
          topProcesses: []
        })
      };
    }
    case "search_index": {
      const ps = await runTypedPs(
        "$svc = Get-Service WSearch -ErrorAction SilentlyContinue; " +
        "$ready = $false; $sampleCount = 0; $err = ''; " +
        "if ($svc -and $svc.Status -eq 'Running') { " +
        "  try { " +
        "    $conn = New-Object System.Data.OleDb.OleDbConnection(\"Provider=Search.CollatorDSO;Extended Properties='Application=Windows'\"); " +
        "    $conn.Open(); " +
        "    $cmd = $conn.CreateCommand(); " +
        "    $cmd.CommandText = \"SELECT TOP 5 System.ItemName FROM SystemIndex WHERE SCOPE='file:\" + ($env:USERPROFILE -replace '\\\\','/') + \"'\"; " +
        "    $r = $cmd.ExecuteReader(); while ($r.Read()) { $sampleCount++ }; $conn.Close(); $ready = $true " +
        "  } catch { $err = $_.Exception.Message } " +
        "} " +
        "@{apiSource='windows-builtin-wsearch-oledb'; externalToolsUsed=$false; serviceStatus=$(if($svc){$svc.Status.ToString()}else{'Missing'}); startType=$(if($svc){$svc.StartType.ToString()}else{'Unknown'}); indexQueryReady=$ready; probedItems=$sampleCount; error=$err} | ConvertTo-Json -Compress"
      );
      return {
        category,
        ...parseJsonOutput(ps.stdout, {
          apiSource: "windows-builtin-wsearch-oledb",
          externalToolsUsed: false,
          serviceStatus: "Unknown",
          indexQueryReady: false
        })
      };
    }
    default:
      throw new Error("Unknown Windows System Manager category: " + category);
  }
}

const INSPECTION_CACHE_TTL_MS = 15000;
const CACHEABLE_CATEGORIES = new Set([
  "display", "audio", "network", "bluetooth", "storage",
  "applications", "startup", "services", "security", "updates", "devices", "peripherals",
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

export async function inspectWindowsSystem(category = "summary", options = {}) {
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
 * Executes strictly typed, allowlisted Windows user-session operations.
 * Privileged/security-disabling mutations are unconditionally refused.
 */
export async function executeWindowsSystemAction({ action, params = {} }) {
  assertKillSwitchInactive();
  const act = String(action || "").trim().toLowerCase();
  if (!act) throw new Error("System action is required.");
  if (BLOCKED_L5_ACTIONS.has(act)) {
    appendAuditEntry({ trustTier: "L5", action: "system_action_blocked_" + act, actor: "windows-manager", detail: { blocked: true } });
    throw new Error(`Action '${act}' is a privileged L5/security operation and is blocked from autonomous execution.`);
  }

  if (act === "audio_volume") {
    const key = String(params.key || "").toLowerCase();
    const level = params.level !== undefined ? Number(params.level) : undefined;
    if (key && !["mute", "unmute", "toggle_mute", "volume_up", "volume_down", "get", "set"].includes(key)) {
      throw new Error("audio_volume key must be one of: get, set, mute, unmute, toggle_mute, volume_up, volume_down.");
    }
    const { runNativeAgentCommand } = await import("../ultron-desktop/native-client.mjs");
    const wasapiAction = key || (level !== undefined ? "set" : "get");
    const wasapiRes = await runNativeAgentCommand("audio_volume", {
      action: wasapiAction,
      ...(level !== undefined ? { level } : {}),
      dryRun: Boolean(params.dryRun)
    }, { timeoutMs: 5000 }).catch(() => null);
    if (wasapiRes?.ok) {
      appendAuditEntry({ trustTier: "L2", action: "system_audio_volume", actor: "windows-manager", detail: { action: wasapiAction, backend: "wasapi", dryRun: Boolean(params.dryRun) } });
      return { ok: true, action: act, key: wasapiAction, result: wasapiRes };
    }
    const fallbackKey = ["mute", "volume_up", "volume_down"].includes(key) ? key : "volume_up";
    const res = await runNativeAgentCommand("volume_key", { key: fallbackKey, dryRun: Boolean(params.dryRun) }, { timeoutMs: 5000 });
    appendAuditEntry({ trustTier: "L2", action: "system_audio_volume", actor: "windows-manager", detail: { key: fallbackKey, backend: "vk_fallback", dryRun: Boolean(params.dryRun) } });
    return { ok: Boolean(res.ok), action: act, key: fallbackKey, result: res };
  }

  if (act === "set_power_scheme") {
    const scheme = String(params.scheme || "").toLowerCase();
    const guid = POWER_SCHEMES[scheme];
    if (!guid) throw new Error("Unsupported power scheme. Valid: balanced, high_performance, power_saver.");
    const before = await inspectCategory("power");
    if (params.dryRun) {
      return {
        ok: true,
        dryRun: true,
        action: act,
        targetScheme: scheme,
        targetGuid: guid,
        rollbackGuid: before.activeSchemeGuid
      };
    }
    const setRes = await runTypedExe("powercfg.exe", ["/setactive", guid], 6000);
    if (setRes.code !== 0) {
      throw new Error(setRes.stderr || setRes.stdout || "powercfg /setactive failed.");
    }
    const after = await inspectCategory("power");
    const verified = after.activeSchemeGuid.toLowerCase() === guid.toLowerCase();
    appendAuditEntry({
      trustTier: "L3",
      action: "system_set_power_scheme",
      actor: "windows-manager",
      detail: { from: before.activeSchemeGuid, to: guid, verified }
    });
    await logEvent("system", `Power scheme changed to ${scheme}`, { from: before.activeSchemeGuid, to: guid });
    return {
      ok: verified,
      action: act,
      scheme,
      rollbackGuid: before.activeSchemeGuid,
      activeSchemeGuid: after.activeSchemeGuid,
      activeSchemeName: after.activeSchemeName
    };
  }

  if (act === "restore_power_scheme") {
    const guid = String(params.guid || "").trim();
    if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(guid)) {
      throw new Error("A valid power scheme UUID is required for restore_power_scheme.");
    }
    const setRes = await runTypedExe("powercfg.exe", ["/setactive", guid], 6000);
    if (setRes.code !== 0) throw new Error(setRes.stderr || setRes.stdout || "powercfg restore failed.");
    const after = await inspectCategory("power");
    return { ok: after.activeSchemeGuid.toLowerCase() === guid.toLowerCase(), action: act, activeSchemeGuid: after.activeSchemeGuid };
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
    const voice = String(params.voice || DEFAULT_ULTRON_VOICE.preferredVoice).trim().slice(0, 120);
    const rateNum = Number.isFinite(Number(params.rate)) ? Math.max(-6, Math.min(6, Math.round(Number(params.rate)))) : DEFAULT_ULTRON_VOICE.rate;
    const rawPitch = String(params.pitch || DEFAULT_ULTRON_VOICE.pitch).trim();
    const pitch = /^(x-low|low|medium|high|x-high|[+-]?\d{1,2}%)$/.test(rawPitch) ? rawPitch : DEFAULT_ULTRON_VOICE.pitch;
    const speakTimeoutMs = Math.max(25000, Math.min(90000, 12000 + text.length * 160));
    let nativeErr = null;
    const { runNativeAgentCommand } = await import("../ultron-desktop/native-client.mjs");
    const nativeRes = await runNativeAgentCommand("voice_speak", {
      text,
      rate: rateNum,
      volume: Number.isFinite(Number(params.volume)) ? Math.max(0, Math.min(100, Math.round(Number(params.volume)))) : 100,
      dryRun: Boolean(params.dryRun)
    }, { timeoutMs: speakTimeoutMs }).catch(err => {
      nativeErr = err;
      return null;
    });
    if (nativeRes?.ok) {
      appendAuditEntry({ trustTier: "L2", action: "system_voice_speak", actor: "windows-manager", detail: { length: text.length, backend: nativeRes.backend || "win32_sapi_com", dryRun: Boolean(params.dryRun) } });
      return { action: act, voice, pitch, ...nativeRes };
    }
    if (nativeErr && /timed out/i.test(String(nativeErr.message || ""))) {
      return {
        ok: false,
        action: act,
        voice,
        pitch,
        spokenLength: text.length,
        backend: "win32_sapi_com",
        error: nativeErr.message
      };
    }
    if (params.dryRun) {
      return { ok: true, dryRun: true, action: act, voice, rate: rateNum, pitch, length: text.length };
    }
    const res = await runTypedPsWithEnv(
      "Add-Type -AssemblyName System.Speech; " +
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
      "try { " +
      "  $voices = @($s.GetInstalledVoices() | Where-Object { $_.Enabled }); " +
      "  $req = $env:ULTRON_VOICE_NAME; " +
      "  $chosen = $voices | Where-Object { $_.VoiceInfo.Name -eq $req } | Select-Object -First 1; " +
      "  if (-not $chosen) { $chosen = $voices | Where-Object { $_.VoiceInfo.Gender -eq 'Male' } | Select-Object -First 1 }; " +
      "  if ($chosen) { $s.SelectVoice($chosen.VoiceInfo.Name) }; " +
      "  $s.Rate = [int]$env:ULTRON_VOICE_RATE; " +
      "  $esc = [System.Security.SecurityElement]::Escape($env:ULTRON_SPEAK_TEXT); " +
      "  $ssml = \"<speak version='1.0' xml:lang='en-US'><prosody pitch='$($env:ULTRON_VOICE_PITCH)'>$esc</prosody></speak>\"; " +
      "  try { $s.SpeakSsml($ssml) } catch { $s.Speak($env:ULTRON_SPEAK_TEXT) }; " +
      "  @{ok=$true; voice=$s.Voice.Name; gender=$s.Voice.Gender.ToString(); rate=$s.Rate; pitch=$env:ULTRON_VOICE_PITCH} | ConvertTo-Json -Compress " +
      "} finally { $s.Dispose() }",
      {
        ULTRON_SPEAK_TEXT: text,
        ULTRON_VOICE_NAME: voice,
        ULTRON_VOICE_RATE: String(rateNum),
        ULTRON_VOICE_PITCH: pitch
      },
      speakTimeoutMs
    );
    const parsed = parseJsonOutput(res.stdout, { ok: res.code === 0, voice, rate: rateNum, pitch });
    appendAuditEntry({ trustTier: "L2", action: "system_voice_speak", actor: "windows-manager", detail: { length: text.length, voice: parsed.voice || voice, pitch, backend: "powershell_fallback" } });
    return { action: act, spokenLength: text.length, ...parsed };
  }

  if (act === "voice_listen_once") {
    if (params.dryRun) {
      const periph = await inspectCategory("peripherals");
      return {
        ok: true,
        dryRun: true,
        action: act,
        micConsent: periph.micConsent,
        speechRecognizers: periph.speechRecognizers || 0,
        privacy: "One-shot push-to-talk only; zero raw audio saved."
      };
    }
    const timeoutSec = Math.max(2, Math.min(Number(params.timeoutSeconds) || 7, 15));
    const { listenOnceWindowsMicrophone } = await import("../ultron-voice/voice-service.mjs");
    const nativeMic = await listenOnceWindowsMicrophone({
      timeoutSeconds: timeoutSec,
      language: params.language || "auto",
      deviceIndex: params.deviceIndex !== undefined ? Number(params.deviceIndex) : undefined
    }).catch(() => null);
    if (nativeMic && (nativeMic.ok || nativeMic.backend === "winmm-hardware" || nativeMic.backend === "vad-only")) {
      appendAuditEntry({ trustTier: "L2", action: "system_voice_listen_once", actor: "owner", detail: { recognized: Boolean(nativeMic.ok), backend: nativeMic.backend || "winmm-hardware" } });
      return { action: act, rawAudioStored: false, ...nativeMic };
    }
    const res = await runTypedPsWithEnv(
      "Add-Type -AssemblyName System.Speech; " +
      "$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine; " +
      "try { " +
      "  $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); " +
      "  $rec.SetInputToDefaultAudioDevice(); " +
      "  $r = $rec.Recognize([TimeSpan]::FromSeconds([int]$env:ULTRON_LISTEN_SEC)); " +
      "  @{ok=($null -ne $r); text=if($r){$r.Text}else{''}; confidence=if($r){[math]::Round($r.Confidence,3)}else{0}} | ConvertTo-Json -Compress " +
      "} finally { $rec.Dispose() }",
      { ULTRON_LISTEN_SEC: String(Math.min(8, timeoutSec)) },
      (timeoutSec + 6) * 1000
    );
    const parsed = parseJsonOutput(res.stdout, { ok: false, text: "", confidence: 0 });
    appendAuditEntry({ trustTier: "L2", action: "system_voice_listen_once", actor: "owner", detail: { recognized: Boolean(parsed.ok), backend: "powershell_fallback" } });
    return { action: act, rawAudioStored: false, ...parsed };
  }

  if (act === "launch_voice_access") {
    if (params.dryRun) {
      const periph = await inspectCategory("peripherals");
      return { ok: Boolean(periph.voiceAccessAvailable), dryRun: true, action: act, voiceAccessAvailable: Boolean(periph.voiceAccessAvailable) };
    }
    const child = spawn("voiceaccess.exe", [], { detached: true, stdio: "ignore", windowsHide: false });
    await new Promise((resolve, reject) => {
      child.on("error", reject);
      setTimeout(resolve, 150);
    });
    child.unref();
    appendAuditEntry({ trustTier: "L2", action: "system_launch_voice_access", actor: "owner" });
    return { ok: true, action: act, launched: "voiceaccess.exe" };
  }

  throw new Error("Unsupported Windows System Manager action: " + act);
}

function runTypedPsWithEnv(script, extraEnv = {}, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(new Error("Windows System Manager is only supported on Windows."));
      return;
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, env: { ...process.env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] }
    );
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("System operation timed out after " + timeoutMs + " ms."));
    }, timeoutMs);
    child.stdout.on("data", d => { out += d.toString(); });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("error", e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !out.trim()) {
        reject(new Error(err.trim() || "PowerShell exited with code " + code));
        return;
      }
      resolve({ code, stdout: out.trim(), stderr: err.trim() });
    });
  });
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

export async function searchWindowsFiles({ query, scope = "profile", limit = 20, dryRun = false } = {}) {
  const cleanQuery = String(query || "").replace(/[\r\n\0]/g, " ").trim().slice(0, 120);
  if (!cleanQuery) {
    throw new Error("Search query is required for windows_file_search.");
  }
  const allowedScopes = new Set(["profile", "desktop", "documents", "downloads", "ultron"]);
  const cleanScope = allowedScopes.has(String(scope || "").toLowerCase()) ? String(scope).toLowerCase() : "profile";
  const maxItems = Math.max(1, Math.min(50, Math.round(Number(limit) || 20)));
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      apiSource: "windows-builtin-wsearch-oledb",
      externalToolsUsed: false,
      query: cleanQuery,
      scope: cleanScope,
      limit: maxItems
    };
  }
  const res = await runTypedPsWithEnv(
    "$q = ($env:ULTRON_SEARCH_QUERY).Trim(); " +
    "$lim = [int]$env:ULTRON_SEARCH_LIMIT; " +
    "$scopeKey = $env:ULTRON_SEARCH_SCOPE; " +
    "$rootPath = switch ($scopeKey) { " +
    "  'desktop' { [Environment]::GetFolderPath('Desktop') } " +
    "  'documents' { [Environment]::GetFolderPath('MyDocuments') } " +
    "  'downloads' { Join-Path $env:USERPROFILE 'Downloads' } " +
    "  'ultron' { $env:ULTRON_APP_ROOT } " +
    "  default { $env:USERPROFILE } " +
    "}; " +
    "$svc = (Get-Service WSearch -ErrorAction SilentlyContinue).Status; " +
    "$rows = @(); $source = 'windows-builtin-wsearch-oledb'; " +
    "$safeLike = $q -replace \"'\",\"''\" -replace '%','[%]' -replace '_','[_]'; " +
    "$scopeUrl = 'file:' + ($rootPath -replace '\\\\','/') -replace \"'\",\"''\"; " +
    "if ($svc -eq 'Running') { " +
    "  try { " +
    "    $conn = New-Object System.Data.OleDb.OleDbConnection(\"Provider=Search.CollatorDSO;Extended Properties='Application=Windows'\"); " +
    "    $conn.Open(); " +
    "    $cmd = $conn.CreateCommand(); " +
    "    $cmd.CommandText = \"SELECT TOP $lim System.ItemName, System.ItemPathDisplay, System.Size, System.DateModified FROM SystemIndex WHERE SCOPE='$scopeUrl' AND System.ItemName LIKE '%$safeLike%' ORDER BY System.DateModified DESC\"; " +
    "    $r = $cmd.ExecuteReader(); " +
    "    while ($r.Read()) { " +
    "      $rows += @{ name=[string]$r[0]; path=[string]$r[1]; size=if($r[2] -isnot [DBNull]){[int64]$r[2]}else{0}; modified=if($r[3] -isnot [DBNull]){([datetime]$r[3]).ToString('o')}else{''} } " +
    "    }; " +
    "    $conn.Close() " +
    "  } catch {} " +
    "} " +
    "if ($rows.Count -eq 0 -and (Test-Path -LiteralPath $rootPath)) { " +
    "  $source = 'windows-builtin-dotnet-fs'; " +
    "  $pattern = '*' + $q + '*'; " +
    "  $rows = @(Get-ChildItem -LiteralPath $rootPath -Filter $pattern -File -Recurse -Depth 4 -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\\(node_modules|\\.git|\\.venv)\\\\' } | Select-Object -First $lim | ForEach-Object { " +
    "    @{ name=$_.Name; path=$_.FullName; size=$_.Length; modified=$_.LastWriteTimeUtc.ToString('o') } " +
    "  }); " +
    "} " +
    "@{ok=$true; apiSource=$source; externalToolsUsed=$false; wsearchStatus=[string]$svc; scope=$scopeKey; scopePath=$rootPath; query=$q; count=$rows.Count; files=@($rows)} | ConvertTo-Json -Compress -Depth 4",
    {
      ULTRON_SEARCH_QUERY: cleanQuery,
      ULTRON_SEARCH_SCOPE: cleanScope,
      ULTRON_SEARCH_LIMIT: String(maxItems),
      ULTRON_APP_ROOT: APP_ROOT
    },
    15000
  );
  const parsed = parseJsonOutput(res.stdout, {
    ok: false,
    apiSource: "windows-builtin-wsearch-oledb",
    externalToolsUsed: false,
    query: cleanQuery,
    scope: cleanScope,
    count: 0,
    files: []
  });
  const files = Array.isArray(parsed.files) ? parsed.files : (parsed.files ? [parsed.files] : []);
  const normalized = {
    ...parsed,
    files,
    count: files.length
  };
  appendAuditEntry({
    trustTier: "L0",
    action: "windows_file_search",
    actor: "windows-manager",
    detail: { scope: cleanScope, count: normalized.count, apiSource: normalized.apiSource }
  });
  return normalized;
}

export { assertKillSwitchInactive, runTypedExe, parseJsonOutput, runTypedPsWithEnv };
