# ULTRON Capability Map

ULTRON groups the system capabilities under one project and one consistent internal naming scheme. The underlying runtimes remain separate processes where required, but are integrated through documented adapters.

| Product area | Responsibility | Current state |
|---|---|---|
| Control Center | Chat, tasks, memory, skills, model settings, autonomous changes & rollback UI, Emergency Kill-Switch | Running on loopback; `/api/health` verified; HTTP root/engine status still require final smoke check |
| Core Orchestrator | Coordinate chat and sequential specialist stages | Implemented; planner-to-reviewer pipeline test passed; not yet a general persistent mission scheduler |
| Memory Core | Persist application memory and task/event state | SQLite/FTS5 memory, five tiers and audit chain tests pass; runtime data remains outside repository |
| Model Router | Route Local/Cloud requests | Existing provider configuration preserved; no model credentials or model settings changed in this update; live-model E2E depends on owner-selected provider |
| Assistant Runtime | Main conversational assistant and MCP client | Installed; `ultron_engineering` connected, two tools enabled (prior integration check) |
| Engineering Engine | Read-only code/project inspection through MCP | CLI status and bridge protocol previously verified; workspace patch changes auto-apply with backup/rollback in v3 |
| Windows Native Engine | Typed desktop perception, input and window management | C++ build and native tests pass; screen capture is blocked in current remote desktop session by DXGI/GDI access denied |
| Browser Automation | CDP headless browser operations | Eight browser tools registered; E2E navigation, click, type, snapshot, screenshot and teardown tests pass |
| Local LLM / MuJoCo | Optional local inference and simulation rendering | Engine modules and regression tests pass; live model endpoint is owner-managed and untouched |
| Messaging Integrations | Telegram and WhatsApp | Placeholder only; not connected |
| Windows Supervisor | Start, stop, health check and optional login startup | Control Center running; current-user `ULTRON-AI` logon task registered with Limited run level; gateway startup not verified |

## Engineering tools

- `engineering_status`: check the installed coding engine version.
- `engineering_inspect`: inspect an existing project workspace on a temporary copy, then remove that copy.

No write or arbitrary shell tool is exposed through this MCP bridge. Dashboard-generated file edits use the autonomous apply + backup/rollback flow in v3 permanent Autonomous Mode.

## Deliberately not enabled

- Catastrophic host destruction (root/home/system recursive wipes, disk/partition tools, raw block-device writes, fork bombs, firmware/bootloader destruction, core OS package removal).
- Actions while the Emergency Kill-Switch is active.
- Public network exposure of the local Control Center.
- Telegram/WhatsApp access before credentials and policy are configured.
- Claims of 24/7 operation before the assistant gateway and startup behavior are verified.

## Hardware note

The current PC has 8 GB RAM and an integrated GPU. Heavy engineering should use a Cloud model; local inference should remain small and optional.


## 2026-11-30 remote verification addendum

| Area | Current evidence | Status |
|---|---|---|
| Control Center | Live health and root routes returned HTTP 200; Node test suite exit 0 | Running / tested |
| Persistent memory | SQLite + FTS5 present; 4 live records; audit chain valid (9 entries) | Implemented; small live dataset |
| Agent council | Eight role definitions exist; Local OpenAI runtime has subagents disabled and reports none active | Configured, not active |
| Model provider | Saved local endpoint :62621 is unreachable; Ollama discovered on :11434; saved model selection left unchanged | Owner configuration needed |
| Skill Factory | Automatic sandbox verification and promotion after benchmark gates; versioned rollback and Hermes sync | Hardened in v3 autonomous mode |
| Clipboard | Removed from automatic Antigravity perception allowlist | Restricted |
| Desktop input | Target HWND and foreground checks added for live keyboard/mouse; target-visible checks for UIA/window actions | Code added; interactive E2E pending |
| Native screen capture | Binary built; actual session currently has no foreground window; DXGI/GDI access denied in previous test | Blocked by desktop session |
| Task recovery | Python TaskDAG has disk checkpoints, budgets, and explicit reconciliation for interrupted non-idempotent nodes | Implemented/tested in engine; not unified with dashboard tasks |
| Windows system operations | Basic metrics, power, windows and UIA primitives exist; broad typed settings adapters and real workflows not verified | Incomplete |
| Assistant lifecycle | `ULTRON-AI` logon task is Ready and starts Control Center; gateway/watchdog not verified | Partial |
| Source rollback | MinGit installed, but project root has no `.git` repository | Incomplete |
| Messaging | Telegram/WhatsApp not configured | Owner credentials/policy required |
| MuJoCo / ULTRON Engineering Engine | MuJoCo 4.0.1 ready; ULTRON Engineering Engine CLI 0.10.5 installed | Ready |

**Completion decision:** ULTRON is not yet at the owner-defined full-operator Definition of Done. Do not mark complete until desktop capture and real app workflows, Python re-test, provider/council activation, unified mission orchestration, startup lifecycle, and project rollback have verified evidence.
