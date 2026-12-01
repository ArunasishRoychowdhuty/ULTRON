import { searchPublicWebEvidence } from "../ultron-core/ultron-tools/tools.mjs";

const result = await searchPublicWebEvidence("llama.cpp lazy mode official documentation");
console.log(JSON.stringify({
  ok: result.ok,
  provider: result.provider,
  count: result.results?.length || 0,
  first: result.results?.[0] || null,
  error: result.error || null
}, null, 2));
if (!result.ok || !result.results?.[0]?.url?.startsWith("http")) process.exitCode = 1;
