import { verifyLinuxPackageInstalled } from "../system/daily-os-tools.mjs";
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

export async function verifyToolPostcondition(toolName, context = {}) {
  if (toolName === "linux_user_files" || toolName === "windows_user_files") {
    return verifyLinuxUserFileMutation(context);
  }
  if ((toolName === "linux_packages" || toolName === "windows_winget") && String(context.args?.action || "").toLowerCase() === "install") {
    if (context.args?.dryRun === true || context.result?.dryRun === true) return null;
    return verifyLinuxPackageInstalled(context.args?.id, { runner: context.runner, manager: context.args?.manager });
  }
  if ((toolName === "linux_processes" || toolName === "windows_processes") && String(context.args?.action || "").toLowerCase() === "stop") {
    if (context.args?.dryRun === true || context.result?.dryRun === true) return null;
    return verifyProcessPidAbsent(context.result?.pid ?? context.result?.target?.pid ?? context.args?.pid);
  }
  return null;
}
