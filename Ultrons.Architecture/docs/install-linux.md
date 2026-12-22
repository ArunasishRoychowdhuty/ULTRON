# ULTRON Linux Setup & Operations Guide

ULTRON supports running the Control Center (`127.0.0.1:8765`), SQLite+FTS5 memory, model router, Google Antigravity SDK council, MuJoCo headless renderer, local LLM probe, and cross-platform tools natively on Linux.

## Requirements

- Linux (tested on Ubuntu 26.04 LTS x86_64)
- **Node.js 22 or later** (`node:sqlite` support)
- **Python 3.11 / 3.12+** with `.venv` created at the repository root
- Optional:
  - **Ollama** or an OpenAI-compatible local endpoint on `127.0.0.1:11434` (or configure a Cloud API key in Control Center **Model & Settings**)
  - **Chromium / Google Chrome / Microsoft Edge** for CDP browser automation (`browser_open` etc.)

## Runtime data and secret protection

- Default Linux data directory: `$XDG_DATA_HOME/ultron` (defaults to `~/.local/share/ultron`), or override with `ULTRON_DATA_DIR`.
- Provider API keys on Linux are encrypted at rest with **AES-256-GCM** using a per-user `0600` key file (`$XDG_DATA_HOME/ultron/.ultron-secret.key`), instead of Windows DPAPI.

## Quick start

```bash
./ultron.sh
```

Or manage the lifecycle individually:

```bash
# Syntax & environment preflight
./Ultrons.Runtime/scripts/preflight.sh

# Start Control Center on 127.0.0.1:8765
./Ultrons.Runtime/scripts/start-ultron.sh

# Check health & engine status
./Ultrons.Runtime/scripts/check-health.sh

# Safely restart or stop
./Ultrons.Runtime/scripts/restart-ultron.sh
./Ultrons.Runtime/scripts/stop-ultron.sh
```

Then open **http://127.0.0.1:8765** in your browser (or launch the optional Tkinter overlay with `./Ultrons.Runtime/scripts/launch-desktop-ui.sh`).

## Running tests on Linux

```bash
npm run check
npm test
npm run test:python
# Or run all Linux-supported JS + Python suites together:
npm run test:linux
```

## Windows-only vs Linux behavior

- **Works natively on Linux**: Control Center HTTP server, Web UI, 5-tier SQLite+FTS5 memory, unified Memory Gateway, audit hash chain, AES-256-GCM secret store, task/mission DAG supervisor, permanent Autonomous Mode policy with Emergency Kill-Switch and Catastrophic Destructive Guard, skills & autonomous change/rollback workflow, Google Antigravity SDK 8-role council, MuJoCo rendering, local LLM/Ollama single-brain orchestration, Linux browser discovery, `xdg-open` URL launch, Linux process listing/stopping (`ps`), storage `statfs`, and desktop `.desktop` app discovery.
- **Windows-only**: `Ultrons.Execution/engines/ultron-windows-native` C++20 Win32/UIA/DXGI/WASAPI/SetupAPI binaries (`ultron_win_agent.exe`, `ultron_privileged_broker.exe`, `ultron_gguf_streamer.exe`), WinGet package commands, Windows Service/Registry/EventLog WMI queries, and Windows built-in mic capture. These report unsupported/unavailable cleanly on Linux without crashing the Control Center.
