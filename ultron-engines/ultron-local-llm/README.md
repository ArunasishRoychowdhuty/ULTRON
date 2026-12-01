# ULTRON Local LLM Engine (`ultron-engines/ultron-local-llm`)

Portable user-space local inference helper and auto-discovery module for OpenAI-compatible servers (`11434` Ollama, `1234` LM Studio, `8080` `llama-server`), tuned for 8 GB RAM Windows 11 laptops (Ryzen 5 5500U + integrated Radeon).

## User-space installation (no UAC)

`ggml.llamacpp` installs as a portable WinGet archive in `%LOCALAPPDATA%\Microsoft\WinGet\Packages\` without requiring UAC elevation:

```powershell
winget install --id ggml.llamacpp --scope user --accept-source-agreements --accept-package-agreements
```

## 8 GB RAM operating profile

- Reserve ~2.5 GB for Windows 11 and ULTRON Control Center / Node / Python runtimes.
- Keep GGUF weights <= ~2.8 GB (`Q4_K_M` 1.5B–3B models such as `Qwen2.5-1.5B-Instruct-Q4_K_M`, `Qwen2.5-3B-Instruct-Q4_K_M`, `Llama-3.2-3B-Instruct-Q4_K_M`, or `SmolLM2-1.7B-Instruct-Q4_K_M`).
- Default `llama-server.exe` settings in `server-helper.mjs`:
  - `--host 127.0.0.1` (loopback only)
  - `--ctx-size 4096` (drops to `2048` if free RAM < 2 GB)
  - `--threads 4`, `--batch-size 512`, `--ubatch-size 256`
  - `--n-gpu-layers 0` (iGPU shares system RAM)
  - `--load-mode mmap` (avoids `mlock` paging stalls), `--flash-attn auto`, `-cb`, `--jinja`

## Exports

- `probe.mjs`: `DISCOVERY_PORTS`, `normalizeOpenAIBase`, `probeOpenAIBase`, `discoverLocalServer`, `findLlamaServerExe`, `checkLlamaServerInstall`, `findLocalGgufModels`, `localLlmStatus`
- `server-helper.mjs`: `RECOMMENDED_8GB_MODELS`, `get8GBRamProfile`, `buildLlamaServerArgs`, `LlamaServerProcess`, `startLlamaServer`, `stopLlamaServer`, `getLlamaServerState`, `pickFreePort`
- `index.mjs`: re-exports both modules.
