# ULTRON V2 — Master Upgrade Roadmap

**Branch:** `ultron-v2`
**Platform:** Ubuntu 26.04 LTS · GNOME Wayland · Node.js + Python 3 · AT-SPI2 · PipeWire · SQLite
**Scope:** Local-first, single-owner autonomous Linux operating agent integrating ULTRON V2 architecture alongside the existing modular codebase.

This roadmap reflects the Linux ULTRON V2 architecture upgrade. Check marks reflect implemented code paths verified by automated Node and Python suites; interactive compositor grants (Wayland ScreenCast/RemoteDesktop prompts and hardware PolicyKit authentication dialogs) are reported honestly by host probes rather than mocked as live GUI passes.

## Design invariants

1. **Single Central Brain**: One canonical local Brain Model (`ollama`/OpenAI-compatible) and one single-slot generation queue (`BrainInferenceQueue` with `maxConcurrent: 1`, priority ordering, timeouts, and `AbortSignal`), ensuring 8 GB RAM host responsiveness while allowing bounded parallel execution of independent deterministic non-LLM DAG nodes.
2. **One Central Policy Engine (`Ultrons.Security/policy/`)**: Permanent Autonomous Mode (`getExecutionMode()` always returns `"autonomous"`) with no Normal mode, approval tokens, mission leases, role ceilings, or workspace boundary; the Emergency Kill-Switch, compact Catastrophic Destructive Guard, and SHA-256 hash-chained SQLite `audit_trail` remain.
3. **Scoped Privilege Elevation**: Ordinary shell, package, desktop, file, credential/config, and policy-file operations run autonomously in v3. Allowlisted host systemd maintenance runs through the **Privileged Broker** (`pkexec` PolicyKit + optional owner-configured `/etc/sudoers.d/ultron-broker` allowlisted service verbs) with kill-switch checks, postcondition verification, and audit logging; no token or lease is required.
4. **Twelve Unified Specialists (`Ultrons.Agents/profiles/*/AGENT.md`)**: `planner`, `web`, `computer`, `coding`, `system`, `research`, `daily`, `vision`, `memory`, `verifier`, `recovery`, and `orchestrator` plus `LEGACY_ROLE_MAP` aliases resolve dynamically to runtime prompts and focus-scoped handoffs with zero cross-agent inheritance. v3 policy does not enforce role tool ceilings.
5. **Unified SQLite Memory Gateway (`Ultrons.Memory/store/`)**: One local owner-memory shared by ULTRON, JARVIS, MAYA, FRIDAY and PRERONA, with persona authorship tags, Hindsight-inspired networks, FTS5/TEMPR RRF retrieval, dense vectors, entity summaries, contradiction resolution, evidence-aware confidence and feedback. Narrow data-domain scopes (for example `execution_evidence_only`) remain available for specialised verification workflows; they are not persona silos.
6. **Ubuntu Wayland Desktop & Perception**: Bounded AT-SPI2 inspection, semantic `uia_action` + postcondition verification, bounded `linux_desktop_events`, user-consented XDG Portal (`ScreenCast` / `RemoteDesktop`), PipeWire/V4L2 sensors, and Mirage visual object detection strictly separated from AT-SPI2 text/OCR.
7. **Self-Improvement & Closed-Loop Missions**: Isolated subprocess sandbox tests, regression benchmarking, versioned rollback, independent verification, interrupted mission reconciliation, Control Center V2 dashboard, and redacted `task_traces` telemetry.

## 14-item upgrade checklist

| # | Upgrade | Status | Foundation / remaining work |
|---:|---|---|---|
| 1 | Unified Memory Gateway + local relationship graph | **Shared owner-memory + hybrid retrieval foundation** | Primary personas read/write one owner-memory in local SQLite with author attribution; narrow purpose-specific scopes remain available. Retrieval unions recent rows, FTS5 and local/optional dense-vector matches; vector storage supports multiple embedding models per memory. Legacy `memory.json` import remains idempotent with an immutable pre-SQLite backup. Snapshot JSON is a compatibility export; `sqlite-vec` is not installed. |
| 2 | Specialist model router | **Single-brain implementation** | `fast`, `planner`, `deep`, `vision`, and `engineer` are logical modes backed by one canonical `local.model`. Settings no longer expose secondary local models; Ollama is constrained to one loaded model and one generation slot. Role-specific prompt/tool/readiness tests remain. |
| 3 | Pre/postcondition + evidence contract | **Filesystem + WinGet + process-stop verification** | Windows Desktop/Downloads/Documents file mutations have independent filesystem checks; WinGet `install` re-queries the exact package ID; Windows process `stop` probes PID absence after execution. Dry-runs remain not-applicable. Copy checks type/size rather than content hash; Recycle Bin checks source-path absence only. Browser, app launch, UIA and other action families still need independent verifiers. |
| 4 | Dynamic schema-constrained DAG planner | **Foundation + live re-plan prototype** | Added bounded JSON DAG validation, node/role/kind/risk checks, dependency and cycle validation, risk heuristics and deterministic fallback. A live re-plan callback now proposes only remaining idempotent L0/L1 work with registered executors; failure-injection tests and shadow-mode acceptance remain pending. |
| 5 | True parallel multi-agent worker actors | **Intentionally deferred — not required** | The selected architecture uses one Brain Model, one generation slot, sequential role turns and one Mission Supervisor. This is the appropriate default for the 8 GB host; safe non-LLM I/O concurrency may be considered only after profiling. No worker-thread LLM swarm is planned. |
| 6 | OmniParser v2 + UI-TARS vision | **Deferred; single-brain default protected** | Windows UIA and the configured Brain Model are the default. The existing Mirage auxiliary vision model is now disabled by default and cannot download weights without two explicit environment opt-ins. Prefer the same Brain Model if it supports multimodal input; any auxiliary model remains a conscious opt-in outside the one-model default. |
| 7 | Background PiP / virtual desktop | **Out of scope by owner decision** | Do not implement a separate or hidden desktop session. ULTRON operates through the owner's logged-in interactive Windows session and the existing single Desktop Actor. |
| 8 | Speculative multi-step UI batching | **Not implemented** | Individual verified actions remain the default. A future batch runner must break on state/focus changes and must not batch sensitive or non-idempotent side effects without checks. |
| 9 | Voyager-style code skill synthesis | **Not implemented** | Existing macro/skill workflow remains bounded. Script generation, sandbox execution, test fixtures, dependency limits and promotion need separate implementation. |
| 10 | OS-level shadow sandbox | **Not implemented** | Engineering proposals use disposable workspace copies, but child processes run as the current Windows user. This is not an OS sandbox. Evaluate Windows Sandbox, WSL2 or VM isolation with filesystem/network boundaries. |
| 11 | Offline LoRA / GRPO model evolution | **Not implemented** | No fine-tuning pipeline or model-weight mutation. An external GPU/isolated host, privacy-filtered datasets, baseline evals and adapter rollback are prerequisites. Nightly training is not appropriate to assume on the 8 GB laptop. |
| 12 | Unified trace telemetry + live system graph | **Tool trace persistence implemented; heartbeat partial** | Every tool contract persists trace ID, tool/action name, mission ID for persisted-mission node turns, status, idempotency, verification summary and duration in the System Brain Graph. Raw arguments and error text are excluded; only bounded error codes are retained. Native process heartbeats and correlation at all mission lifecycle boundaries remain incomplete; worker correlation is not in scope while execution is sequential. |
| 13 | Secure Telegram/WhatsApp integration | **Explicitly deferred — excluded by owner** | No messaging connector, remote approval or messenger bot work is included in this V2 scope. Keep the existing connector placeholders disconnected. Local voice functionality is tracked independently and is not coupled to messaging. |
| 14 | Documentation sync + real desktop acceptance | **Docs and focused tests updated** | README/architecture/roadmap are synchronized and V2 tests added. Real app install, image edit, game interaction, browser profile control, long-run recovery and Windows desktop acceptance remain pending. |

**Owner scope decision (2026-12-05):** Telegram and WhatsApp full integration is excluded from this upgrade. Do not spend implementation effort on messenger pairing, remote approvals, message delivery or bot workflows. Continue with the other roadmap items. This does not remove local voice tests.
**v3 decision (2026-12-22):** ULTRON moved to permanent Autonomous Mode. Normal mode, HMAC approval tokens, mission leases, role ceilings, workspace boundaries, and credential/sensitive-file blocks were removed; only the Emergency Kill-Switch and Catastrophic Destructive Guard remain in the policy engine.

## Implemented foundations

### Memory Gateway

`Ultrons.Memory/store/memory-gateway.mjs` provides a shared facade for memory writes, FTS search, metadata, owner profile access and relationship triples. The five existing tiers remain personal, episodic, semantic, procedural and failure. Metadata stores confidence, verification state, source reference and provenance. The relationship tables form a lightweight local graph, not a full GraphRAG engine.

### Specialist model profiles

`Ultrons.Brain/model-router/specialist-roles.mjs` declares five profiles:

- `fast` — low-latency chat and tool dispatch.
- `planner` — structured goal decomposition.
- `deep` — long-horizon reasoning, research and recovery.
- `vision` — visual interpretation.
- `engineer` — code generation and review.

All five roles resolve to the same configured `local.model`; legacy `fastModel`, `analysisModel` and per-role overrides are migration inputs only and are not persisted by the current settings API. Reasoning depth changes through prompt and reasoning-mode selection, not model downloads. Provider readiness and model-fit checks still apply.

### Dynamic planner

`goal-dag-planner.mjs` validates model/injected/custom plans and deterministic templates with the same graph contract. Model planning is opt-in through `ULTRON_DYNAMIC_DAG_PLANNER=1`; deterministic templates remain default. Code tasks and high-risk language are raised to at least L2 and carry risk metadata. The v3 Catastrophic Destructive Guard and kill-switch remain authoritative.

### Execution evidence

`execution-contract.mjs` records trace ID, idempotency classification, optional pre/postcondition results, evidence and whether postcondition verification was explicitly satisfied. It preserves legacy array result shapes. It does not magically verify a UI or file change; tool-specific evidence callbacks still need to be added for each action family.

## Recommended order

1. Finish Memory Gateway migrations and schema/backup tests.
2. Add specialist-role UI configuration, readiness and RAM-fit status.
3. Add per-tool verifiers for files, browser, UIA, installs and exports.
4. Run model-generated DAG in shadow/preview mode first; compare against deterministic plans and enable only for selected low-risk tasks.
5. Keep the mission executor sequential and complete failure-injection coverage for safe live re-planning. Preserve one Desktop Actor for foreground keyboard/mouse/UIA mutations.
6. Evaluate vision engines with repeatable Windows app benchmarks before choosing models.
7. Test OS sandbox technology and browser identity boundaries.
8. Add skill candidate replay, unseen-task evaluation, regression thresholds and automatic promotion after sandbox + benchmark gates.
9. Build trace/heartbeat telemetry and full-duplex voice after threat-model review.
10. Complete real interactive Windows acceptance and keep blocked tests marked BLOCKED.

## Validation

- `npm run check` — syntax checks for current and new V2 modules/tests.
- `npm run test:v2` — cross-platform focused memory, DAG, execution-contract and recovery tests.
- `npm test` and Python/native suites — Windows-oriented full regression. A Linux run may stop on SetupAPI/DPAPI assertions; that is an environment mismatch, not a Windows pass.
- Real desktop acceptance requires an online interactive Windows session, ready model provider, native HostAgent, disposable approved test assets and active kill-switch.

## Definition of Done

ULTRON V2 is not complete until auditable evidence shows multi-step goal execution across real desktop apps/browser environments; independent result verification; recovery through materially different strategies; repeated verified experience becoming tested skills; degraded candidates being rejected; and kill-switch + Catastrophic Destructive Guard boundaries being preserved during source updates. Model-weight training, virtual desktop operation and unrestricted kernel control are not prerequisites.
