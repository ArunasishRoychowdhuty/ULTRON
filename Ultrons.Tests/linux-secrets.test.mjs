import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-secrets-"));
process.env.ULTRON_DATA_DIR = temp;

const { ensureStore, readJson } = await import("../Ultrons.Memory/store/store.mjs");
const {
  saveProviderConfig,
  resolveProvider,
  getPublicProviderConfig
} = await import("../Ultrons.Brain/model-router/providers.mjs");

await ensureStore();
await saveProviderConfig({
  mode: "cloud",
  cloud: { apiBase: "https://api.openai.com/v1", model: "gpt-test", apiKey: "sk-test-1234567890" },
  local: { apiBase: "http://127.0.0.1:11434/v1", model: "qwen2.5:1.5b", apiKey: "" }
});

const raw = await readJson("providers.json", {});
assert.equal(raw.cloud.apiKey, undefined, "Plaintext API key should never be saved");
assert.match(raw.cloud.apiKeyEncrypted, /^ultron-aes256gcm:v1:/, "Saved secret must use AES-256-GCM encryption");

const keyStat = await fs.stat(path.join(temp, ".ultron-secret.key"));
assert.equal(keyStat.mode & 0o777, 0o600, "Local secret key file must have 0600 permissions");

const pub = await getPublicProviderConfig();
assert.equal(pub.cloud.configured, true);
assert.equal(pub.cloud.apiKey, undefined);

const resolved = await resolveProvider("deep", { probeLocal: false });
assert.equal(resolved.apiKey, "sk-test-1234567890", "Decrypted API key should match original");
assert.equal(resolved.model, "gpt-test");

await saveProviderConfig({ cloud: { clearApiKey: true } });
const pubAfterClear = await getPublicProviderConfig();
assert.equal(pubAfterClear.cloud.configured, false);

await fs.rm(temp, { recursive: true, force: true });
console.log("PASS: Linux AES-256-GCM secret protection verified.");
