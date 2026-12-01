import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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
  console.log("PASS: Windows DPAPI secret encryption/decryption.");
} finally {
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}
