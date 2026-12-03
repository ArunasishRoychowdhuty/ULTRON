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
                                      Review + trusted checks
                                                     |
                                      Pending Approvals queue
                                                     |
                                      Owner approval + backup/rollback
```

The Control Center is the management UI and local HTTP service (`:8765`). For live chat (`POST /api/chat`), the Control Center invokes `runTwoTierHybridTurn()` from the Local LLM Engine: Tier 0 deterministic macro/fast-command routing, Tier 1 fast model execution, and Tier 2 analysis-model escalation. The orchestrator's `runAssistantTurn()` uses the Model Router and configured specialist role profiles. The optional C++ GGUF streamer is limited to bounded file inspection/pre-warming; it is not an inference engine. The standalone **Assistant Runtime** (Hermes) is a separate external runtime connected via memory/skill synchronization and the local stdio MCP bridge (`ultron_engineering`). ULTRON Engineering Engine performs specialist inspection and sandboxed proposal work through that MCP adapter; original files change only after owner approval.

## Components

### Control Center
- Entry point: `ultron-apps/ultron-control-center/server/server.mjs`
- Web assets: `ultron-apps/ultron-control-center/web/`
- Local endpoint: `http://127.0.0.1:8765`
- Loopback binding only; not a public service.

### Core
- `ultron-core/ultron-memory/`: application data location and JSON store access.
- `ultron-core/ultron-model-router/`: Local/Cloud provider routing and Windows DPAPI-protected keys.
- `ultron-core/ultron-orchestrator/`: assistant turn and sequential specialist task flow.
- `ultron-core/ultron-tools/`: allowlisted PC tools, project inspection and staged file proposals.

### Engines
- `ultron-engines/ultron-assistant-runtime/`: ULTRON policy, setup notes and adapter boundary for the primary assistant.
- `ultron-engines/ultron-code-engine/`: ULTRON-owned adapter to the vendor-managed engineering runtime.
- The bridge exposes status, read-only inspection, bounded proposal staging and ULTRON self-improvement. Proposal runs use disposable copies, independent review, trusted checks, path/hash validation and the Pending Approvals queue; no direct production overwrite occurs.

### Integrations and skills
- `ultron-integrations/ultron-mcp/`: MCP registration and compatibility notes.
- `ultron-integrations/ultron-messaging/`: future messaging connector slots; not connected yet.
- `ultron-skills/`: reusable instructions. The engineering delegation skill defines allowed and prohibited actions.

### Storage
- Live Control Center state is kept in `%LOCALAPPDATA%\ULTRON`, outside the source tree.
- Approved project folders live under `ultron-workspaces/projects/`.
- Disposable inspect copies live under `ultron-workspaces/scratch/`.

## Permission model

- No unrestricted shell/PowerShell tool is exposed through the Control Center.
- Dashboard-generated file changes are staged and require an explicit owner approval.
- Staged changes verify the original file hash before applying.
- The engineering MCP bridge does not write to original workspaces; it uses a disposable copy.
- The bridge sanitizes the environment passed to the child process, rejects path traversal and symbolic links, limits concurrent jobs and terminates timed-out process trees.
- This is not an OS-level sandbox. A child process runs as the current Windows user; use a separate Windows account or VM for untrusted code.

## Current execution limits

The target PC has 8 GB RAM and integrated graphics. Heavy reasoning should use a configured Cloud provider. Parallel independent agent execution is intentionally limited. Messaging gateways and unattended 24/7 operation are not considered active until separately configured and tested.
