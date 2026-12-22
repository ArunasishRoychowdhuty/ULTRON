import { verifyLinuxPackageInstalled } from "../system/daily-os-tools.mjs";
import { getMemoryDb } from "../../Ultrons.Memory/store/memory-db.mjs";
import fs from "node:fs/promises";

async function inspectPath(target) {
  if (typeof target !== "string" || !target.trim()) return null;
  try {
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink()) return null;
    return stat;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    throw error;
  }
}

function statEvidence(stat) {
  if (!stat) return { exists: false };
  return {
    exists: true,
    type: stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other",
    size: stat.isFile() ? stat.size : 0,
    modifiedAt: stat.mtime.toISOString()
  };
}

/**
 * Independently verifies observable filesystem postconditions for bounded
 * Desktop/Downloads/Documents mutations. Copy verification compares top-level
 * type and file size, not byte-for-byte content or a cryptographic hash.
 */
export async function verifyLinuxUserFileMutation({ args = {}, result = {} } = {}) {
  const action = String(args.action || "").trim().toLowerCase();
  if (args.dryRun === true || result?.dryRun === true) return null;
  if (!["mkdir", "copy", "move", "rename", "trash"].includes(action)) return null;
  if (!result || result.ok === false) {
    return { ok: false, name: `linux_user_files_${action}`, reason: "operation_did_not_report_success" };
  }

  if (action === "mkdir") {
    const stat = await inspectPath(result.path);
    const ok = Boolean(stat?.isDirectory());
    return {
      ok,
      name: "directory_exists",
      detail: ok ? "Created directory exists on disk." : "Created directory was not found.",
      evidence: { type: "filesystem_postcondition", action, path: result.path, target: statEvidence(stat) }
    };
  }

  if (action === "copy") {
    const [source, destination] = await Promise.all([inspectPath(result.from), inspectPath(result.to)]);
    const sameType = Boolean(source && destination) &&
      source.isDirectory() === destination.isDirectory() &&
      source.isFile() === destination.isFile();
    const sameFileSize = !source?.isFile() || !destination?.isFile() || source.size === destination.size;
    const ok = Boolean(source && destination && sameType && sameFileSize);
    return {
      ok,
      name: "copy_destination_shape_matches",
      detail: ok
        ? "Source and destination exist with matching top-level type and file size."
        : "Copy postcondition failed: source/destination presence, type or file size differs.",
      evidence: {
        type: "filesystem_postcondition", action,
        source: statEvidence(source), destination: statEvidence(destination),
        contentHashCompared: false
      }
    };
  }

  if (action === "move" || action === "rename") {
    const [source, destination] = await Promise.all([inspectPath(result.from), inspectPath(result.to)]);
    const ok = !source && Boolean(destination);
    return {
      ok,
      name: "move_source_absent_destination_exists",
      detail: ok
        ? "Source path is absent and destination path exists."
        : "Move/rename postcondition failed: source still exists or destination is missing.",
      evidence: {
        type: "filesystem_postcondition", action,
        source: statEvidence(source), destination: statEvidence(destination)
      }
    };
  }

  const source = await inspectPath(result.path);
  const ok = result.recycleBin === true && source === null;
  return {
    ok,
    name: "xdg_trash_source_path_absent",
    detail: ok
      ? "Original path is absent after moving it to the XDG Trash; trash contents are not independently enumerated."
      : "Trash postcondition failed: operation was not confirmed or original path remains.",
    evidence: {
      type: "filesystem_postcondition", action,
      source: statEvidence(source),
      recycleBinReported: result.recycleBin === true,
      recycleBinContentsEnumerated: false
    }
  };
}

/**
 * Independently checks that a stopped process PID no longer exists. Signal 0
 * is an existence probe only; it does not send a termination signal.
 */
export function verifyProcessPidAbsent(pidValue) {
  const pid = Number(pidValue);
  if (!Number.isInteger(pid) || pid <= 4) {
    return {
      ok: false,
      name: "process_pid_absent",
      detail: "A safe process ID was not available for independent verification.",
      evidence: { type: "process_existence_probe", pid: null, processAbsent: false }
    };
  }
  try {
    process.kill(pid, 0);
    return {
      ok: false,
      name: "process_pid_absent",
      detail: "The target PID still exists after the stop operation.",
      evidence: { type: "process_existence_probe", pid, processAbsent: false }
    };
  } catch (error) {
    if (error?.code === "ESRCH") {
      return {
        ok: true,
        name: "process_pid_absent",
        detail: "The target PID no longer exists after the stop operation.",
        evidence: { type: "process_existence_probe", pid, processAbsent: true }
      };
    }
    return {
      ok: false,
      name: "process_pid_absent",
      detail: "The process-existence probe could not confirm that the PID is absent.",
      evidence: {
        type: "process_existence_probe",
        pid,
        processAbsent: null,
        errorCode: /^[A-Za-z0-9_.-]{1,48}$/.test(String(error?.code || "")) ? error.code : "probe_error"
      }
    };
  }
}

const VERIFIED_PROBE_TOOLS = new Set([
  "get_pc_status", "linux_power_status", "linux_windows", "linux_processes",
  "linux_system_inspect", "linux_perceive", "linux_metrics", "linux_installed_apps",
  "linux_serial_ports", "linux_hardware_drivers", "linux_audio_devices", "linux_camera_devices",
  "linux_uia_tree", "linux_uia_read_text", "linux_screen_ocr", "linux_inotify",
  "local_llm_status", "desktop_companion_status", "desktop_companion_refresh",
  "privileged_broker_status", "web_research", "browser_snapshot", "search_memory",
  "search_memory_graph", "get_owner_profile", "list_skills", "list_skill_macros",
  "list_personal_routines", "adaptive_recovery_stats", "list_workspace_files",
  "read_workspace_file", "analyze_code_and_deps", "antigravity_doctor", "mission_control",
  "linux_packages", "linux_cli_hub", "list_app_adapters", "linux_desktop_events",
  "linux_wayland_portal", "linux_process_monitor", "linux_file_search"
]);

async function verifyCapturedFilePostcondition(result, { requireNonEmpty = false, name = "artifact_exists" } = {}) {
  if (result?.skipped === true || result?.captureSkipped === true) return null;
  const target = result?.outputPath || result?.capture?.outputPath || result?.fallbackScreenshot?.outputPath || result?.path || result?.savedPath;
  if (typeof target !== "string" || !target.trim()) return null;
  const stat = await inspectPath(target);
  const ok = Boolean(stat?.isFile() && (!requireNonEmpty || stat.size > 0));
  return {
    ok,
    name,
    detail: ok ? "Output file exists on disk after execution." : "Expected output file was not found on disk.",
    evidence: { type: "filesystem_stat", path: target, target: statEvidence(stat) }
  };
}

export async function verifyToolPostcondition(toolName, context = {}) {
  const args = context?.args || {};
  const result = context?.result;
  if (args.dryRun === true || result?.dryRun === true) return null;

  if (toolName === "linux_user_files" || toolName === "windows_user_files") {
    const action = String(args.action || "").trim().toLowerCase();
    if (action === "write_text" && result?.ok !== false) {
      return verifyCapturedFilePostcondition(result, { name: "file_written" });
    }
    return verifyLinuxUserFileMutation(context);
  }
  if ((toolName === "linux_packages" || toolName === "windows_winget") && String(args.action || "").toLowerCase() === "install") {
    return verifyLinuxPackageInstalled(args.id, { runner: context.runner, manager: args.manager });
  }
  if ((toolName === "linux_processes" || toolName === "windows_processes") && String(args.action || "").toLowerCase() === "stop") {
    return verifyProcessPidAbsent(result?.pid ?? result?.target?.pid ?? args.pid);
  }

  if (!result || (typeof result === "object" && !Array.isArray(result) && (result.ok === false || result.error))) {
    return null;
  }

  if (toolName === "save_memory" && result?.id) {
    try {
      const found = getMemoryDb().prepare("SELECT 1 FROM memories WHERE id = ?").get(String(result.id));
      return {
        ok: Boolean(found),
        name: "memory_row_persisted",
        detail: found ? "Saved memory verified in SQLite store." : "Saved memory ID missing from SQLite store.",
        evidence: { type: "sqlite_row", table: "memories", id: String(result.id), exists: Boolean(found) }
      };
    } catch { return null; }
  }

  if (toolName === "link_memory" && result?.id) {
    try {
      const found = getMemoryDb().prepare("SELECT 1 FROM memory_triples WHERE id = ?").get(String(result.id));
      return {
        ok: Boolean(found),
        name: "memory_triple_persisted",
        detail: found ? "Linked triple verified in SQLite memory graph." : "Triple missing from SQLite.",
        evidence: { type: "sqlite_row", table: "memory_triples", id: String(result.id), exists: Boolean(found) }
      };
    } catch { return null; }
  }

  if (["linux_screen_capture", "linux_mic_capture", "linux_camera_capture", "web_download_to_file"].includes(toolName)) {
    return verifyCapturedFilePostcondition(result, { requireNonEmpty: true });
  }

  if (toolName === "run_app_workflow" && String(args.action || result.action || "").toLowerCase() === "youtube_play") {
    const ok = result.playbackVerified === true;
    return {
      ok,
      name: "youtube_playback_verified",
      detail: ok ? "YouTube media playback verified." : "Page opened without verified playback.",
      evidence: { type: "media_playback", videoOpened: Boolean(result.videoOpened), playbackVerified: Boolean(result.playbackVerified) }
    };
  }

  if (toolName === "run_shell_command" || toolName === "run_build_test_loop") {
    const ok = result.ok === true && (result.exitCode === undefined || result.exitCode === 0);
    return {
      ok,
      name: "command_exit_zero",
      detail: ok ? "Command completed with exit code 0." : "Command did not exit cleanly.",
      evidence: { type: "process_exit", exitCode: result.exitCode ?? (ok ? 0 : 1) }
    };
  }

  if (toolName === "git_intelligence" || toolName === "terminal_session" || toolName === "propose_file_change" || toolName === "patch_workspace_file" || toolName === "approve_change") {
    const ok = result.ok === true || Boolean(result.id || result.proposal?.id || result.sessionId);
    return {
      ok,
      name: `${toolName}_verified`,
      detail: ok ? "Repository/workspace operation recorded with structured output." : "Missing expected operation output.",
      evidence: { type: "operation_state", ok }
    };
  }

  if (["launch_app", "open_url", "linux_manage_window", "linux_focus", "linux_compositor", "linux_uia_action", "linux_type_text", "linux_key_combo", "linux_mouse", "desktop_app_control", "run_app_workflow"].includes(toolName)) {
    const pid = Number(result.pid || 0);
    if (toolName === "launch_app" && Number.isInteger(pid) && pid > 4) {
      const pidCheck = verifyProcessPidAbsent(pid);
      if (!pidCheck.ok) {
        return { ok: true, name: "launched_pid_alive", detail: "Launched PID is running.", evidence: { type: "process_existence_probe", pid, processAlive: true } };
      }
    }
    const ok = Boolean(
      result.ok === true &&
      (result.verified === true || result.delivered === true || result.launched === true || result.hwnd || result.window || result.activeWindow || result.workspaces || result.tiled || result.typed || result.clicked || result.action || result.app || result.url)
    );
    return {
      ok,
      name: "desktop_action_observed",
      detail: ok ? "Desktop/app action returned observable target state." : "No observable target state returned.",
      evidence: { type: "desktop_state", toolName, verified: ok }
    };
  }

  if (["linux_system_action", "linux_audio_apps", "linux_audio_duck", "linux_mpris", "linux_dbus_native", "linux_clipboard", "linux_system_recover", "browser_open", "browser_navigate", "browser_click", "browser_type", "browser_select", "browser_wait_for", "browser_scroll", "browser_eval", "browser_screenshot", "browser_close", "propose_skill", "compile_skill_macro", "save_owner_profile", "schedule_personal_routine", "delete_personal_routine", "run_skill_macro"].includes(toolName)) {
    const ok = result.ok === true;
    return {
      ok,
      name: "state_result_observed",
      detail: ok ? "System/browser/learning action returned verified ok state." : "Action did not report ok state.",
      evidence: { type: "structured_result", toolName, ok }
    };
  }

  if (VERIFIED_PROBE_TOOLS.has(toolName)) {
    const ok = Array.isArray(result) || (typeof result === "object" && Object.keys(result).length > 0 && result.ok !== false);
    return {
      ok,
      name: "probe_payload_observed",
      detail: ok ? "Read/inspection probe returned structured OS/knowledge state." : "Empty probe result.",
      evidence: { type: "structured_probe", isArray: Array.isArray(result) }
    };
  }

  return null;
}
