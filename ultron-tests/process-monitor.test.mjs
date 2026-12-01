import assert from "node:assert/strict";
import { summarizeProcessRows } from "../ultron-core/ultron-system/process-monitor.mjs";

const result = summarizeProcessRows([
  { pid: 101, name: "OpenTTD", ramMB: 80, window: "OpenTTD" },
  { pid: 102, name: "OpenTTD", ramMB: 82, window: "OpenTTD" },
  { pid: 201, name: "Photoshop", ramMB: 1100, window: "Adobe Photoshop" },
  { pid: 301, name: "notepad", ramMB: 2, window: "Untitled - Notepad" },
  { pid: 302, name: "Adobe Desktop Service", ramMB: 23 },
  { pid: 0, name: "OpenTTD", ramMB: 1 }
]);

assert.equal(result.processCount, 4);
assert.deepEqual(result.duplicates, [{ name: "openttd", count: 2, pids: [101, 102] }]);
assert.equal(result.processes.some(item => item.name === "notepad"), false);

const clean = summarizeProcessRows([{ pid: 401, name: "Photoshop", ramMB: 900 }]);
assert.equal(clean.processCount, 1);
assert.equal(clean.duplicates.length, 0);

console.log("PASS: Process monitor normalizes application rows and flags duplicate instances.");
