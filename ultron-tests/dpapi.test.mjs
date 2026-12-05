import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

if (process.platform !== "win32") {
  console.log("SKIP: Windows DPAPI integration test requires a Windows host.");
  process.exit(0);
}

const powershellProbe = spawnSync(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", "Import-Module Microsoft.PowerShell.Security -ErrorAction Stop; if (-not (Get-Command ConvertTo-SecureString -ErrorAction SilentlyContinue)) { exit 2 }"],
  { encoding: "utf8", timeout: 10000, windowsHide: true }
);
if (powershellProbe.error || powershellProbe.status !== 0) {
  console.log("SKIP: hosted Windows image cannot load Microsoft.PowerShell.Security; DPAPI integration must be run on the owner's Windows installation.");
  process.exit(0);
}

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-dpapi-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { saveProviderConfig, resolveProvider } = await import("../ultron-core/ultron-model-router/providers.mjs");

await ensureStore();
try {
  const cfg=await saveProviderConfig({
    mode:"cloud",
    cloud:{apiBase:"https://example.invalid/v1",model:"ultron-dpapi-test",apiKey:"ULTRON-FAKE-TEST-SECRET"},
    local:{apiBase:"http://127.0.0.1:11434/v1",model:"",apiKey:""}
  });
  assert.equal(cfg.cloud.configured,true);
  const resolved=await resolveProvider("coding");
  assert.equal(resolved.apiKey,"ULTRON-FAKE-TEST-SECRET");
  console.log("PASS: Windows DPAPI secret encryption/decryption through the host PowerShell security module.");
} finally {
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}
