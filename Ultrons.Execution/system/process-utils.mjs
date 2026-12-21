import { spawn } from "node:child_process";

export function spawnDetached(exe, args = [], { windowsHide = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide });
    let settled = false;
    child.once("error", error => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      const pid = child.pid;
      child.unref();
      resolve({ pid });
    });
  });
}
