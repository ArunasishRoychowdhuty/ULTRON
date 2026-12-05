# ULTRON Local LLM Engine (`ultron-engines/ultron-local-llm`)

Portable user-space local inference helper and auto-discovery module for OpenAI-compatible servers (`11434` Ollama, `1234` LM Studio, `8080` `llama-server`), tuned for 8 GB RAM Windows 11 laptops (Ryzen 5 5500U + integrated Radeon).

## User-space installation (no UAC)

`ggml.llamacpp` installs as a portable WinGet archive in `%LOCALAPPDATA%\Microsoft\WinGet\Packages\` without requiring UAC elevation:

```powershell
winget install --id ggml.llamacpp --scope user --accept-source-agreements --accept-package-agreements
```

## 8 GB RAM operating profile

- Reserve ~2.5 GB for Windows 11 and ULTRON Control Center / Node / Python runtimes.
- Select one GGUF Brain Model that fits the measured machine budget (examples include `Qwen2.5-1.5B-Instruct-Q4_K_M`, `Qwen2.5-3B-Instruct-Q4_K_M`, `Llama-3.2-3B-Instruct-Q4_K_M`, or `SmolLM2-1.7B-Instruct-Q4_K_M`). Do not configure separate local fast/analysis/vision/coding model downloads.
- Default `llama-server.exe` settings in `server-helper.mjs`:
  - `--host 127.0.0.1` (loopback only)
  - `--ctx-size 4096` (drops to `2048` if free RAM < 2 GB)
  - `--threads 4`, `--batch-size 512`, `--ubatch-size 256`
  - `--n-gpu-layers 0` (iGPU shares system RAM)
  - `--load-mode mmap` (avoids `mlock` paging stalls), `--flash-attn auto`, `-cb`, `--jinja`

## Single-brain runtime policy

- Configure one canonical `local.model` in ULTRON Settings. All specialist roles use the same model weights with different system prompts and reasoning budgets.
- `start-ollama.ps1` sets `OLLAMA_MAX_LOADED_MODELS=1` and `OLLAMA_NUM_PARALLEL=1`; the provider router also unloads stale resident models before local inference.
- If the selected model does not fit, ULTRON stops and reports the resource failure. It does not silently swap to or download another model.
- Tier 0 deterministic macros remain zero-LLM. Deeper planning/research is a reasoning mode, not a second model.
- Memory defaults to SQLite FTS5 and relationship triples. Embedding retrieval is disabled unless the owner explicitly sets `ULTRON_EMBED_MODEL`; the default must not pull `all-minilm` or another second model.

## Exports

- `probe.mjs`: `DISCOVERY_PORTS`, `normalizeOpenAIBase`, `probeOpenAIBase`, `discoverLocalServer`, `findLlamaServerExe`, `checkLlamaServerInstall`, `findLocalGgufModels`, `localLlmStatus`
- `server-helper.mjs`: `RECOMMENDED_8GB_MODELS`, `get8GBRamProfile`, `buildLlamaServerArgs`, `LlamaServerProcess`, `startLlamaServer`, `stopLlamaServer`, `getLlamaServerState`, `pickFreePort`
- `index.mjs`: re-exports both modules.
