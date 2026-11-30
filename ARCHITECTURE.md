# ULTRON — System Architecture

## Product boundary

ULTRON is the product identity and project boundary. The Control Center, core services, assistant runtime adapter, engineering engine adapter, skills, integrations and workspaces are maintained as one product. Some execution runtimes are third-party programs installed outside the repository; their vendor-managed files are not renamed or moved.

## Top-level flow

```text
User
  |
  v
ULTRON Control Center -------------------------------+
  |                                                  |
  v                                                  v
Core Orchestrator                              Assistant Runtime
  |                                                  |
  +--> Memory Core                                   |
  +--> Model Router                                  |
  +--> Internal Tool Registry                        |
  +--> Task / Approval Pipeline                      |
                                                     |
                                      Local stdio MCP |
                                                     v
                                              Engineering Engine
                                                     |
                                      Disposable workspace copy
                                                     |
                                      Inspection result only
```

The Control Center is the management UI and local HTTP service. The Assistant Runtime is the primary conversational agent. The Engineering Engine performs specialist engineering inspection through a narrow MCP adapter.

## Components

### Control Center
- Entry point: `apps/control-center/server/server.mjs`
- Web assets: `apps/control-center/web/`
- Local endpoint: `http://127.0.0.1:8765`
- Loopback binding only; not a public service.

### Core
- `core/memory/`: application data location and JSON store access.
- `core/model-router/`: Local/Cloud provider routing and Windows DPAPI-protected keys.
- `core/orchestrator/`: assistant turn and sequential specialist task flow.
- `core/tools/`: allowlisted PC tools, project inspection and staged file proposals.

### Engines
- `engines/assistant-runtime/`: ULTRON policy, setup notes and adapter boundary for the primary assistant.
- `engines/code-engine/`: local MCP bridge to the specialist coding CLI.
- The code-engine bridge exposes `engineering_status` and `engineering_inspect`. Inspection is performed on a disposable workspace copy and cleaned afterwards.

### Integrations and skills
- `integrations/mcp/`: MCP registration and compatibility notes.
- `integrations/messaging/`: future messaging connector slots; not connected yet.
- `skills/`: reusable instructions. The engineering delegation skill defines allowed and prohibited actions.

### Storage
- Live Control Center state is kept in `%LOCALAPPDATA%\ULTRON`, outside the source tree.
- Approved project folders live under `workspaces/projects/`.
- Disposable inspect copies live under `workspaces/scratch/`.

## Permission model

- No unrestricted shell/PowerShell tool is exposed through the Control Center.
- Dashboard-generated file changes are staged and require an explicit owner approval.
- Staged changes verify the original file hash before applying.
- The engineering MCP bridge does not write to original workspaces; it uses a disposable copy.
- The bridge sanitizes the environment passed to the child process, rejects path traversal and symbolic links, limits concurrent jobs and terminates timed-out process trees.
- This is not an OS-level sandbox. A child process runs as the current Windows user; use a separate Windows account or VM for untrusted code.

## Current execution limits

The target PC has 8 GB RAM and integrated graphics. Heavy reasoning should use a configured Cloud provider. Parallel independent agent execution is intentionally limited. Messaging gateways and unattended 24/7 operation are not considered active until separately configured and tested.
