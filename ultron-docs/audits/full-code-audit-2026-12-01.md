# ULTRON Full Code Audit — 2026-12-01

## Scope and method

This audit covers the repository's non-privacy/non-security engineering behavior: architecture, correctness, task orchestration, cancellation, concurrency, runtime health, model routing, memory and skill sync, performance/resource fit, native/desktop engine behavior, test automation, maintainability, documentation accuracy and deployment readiness.

Privacy and security review are explicitly outside this report.

The review combined repository inventory, source inspection of the Control Center, core orchestrator, mission supervisor, model router, memory store/sync, runtime gateway, Windows native C++ engine, desktop companion, voice integration, Antigravity Skill Factory and local LLM hybrid engine; full JavaScript test suite; repository-wide JS/Python/PowerShell parse checks; Python package consistency check; native C++ test executable; Python test suites; and isolated temporary-database reproductions for mission cancellation and duplicate concurrent execution.

No production source file was changed during this audit. Reproduction tests used temporary data directories. The working tree was already modified before this audit; all pre-existing tracked and untracked work was left untouched.

## Executive assessment

ULTRON has a substantial working foundation: the JavaScript integration suite passes, the native C++ test executable passes, desktop UIA/window workflows pass in the integrated suite, mission crash-recovery paths are tested, and the system graph and voice routing are operational.

It is not yet a reliable unattended autonomous operator. Two mission-supervisor defects were reproduced: cancellation does not stop the runner, and two concurrent runners can execute the same node twice. The health endpoint can report healthy while the configured model has not been shown to be usable. The advertised two-tier hybrid inference engine is not connected to the Control Center chat path. The Python test suite has one stale failing expectation, and normal test automation omits the Python and native test suites.

## Findings

### P1 — Mission cancellation does not stop an active mission runner

**Location:** `ultron-core/ultron-missions/mission-supervisor.mjs:414` (`cancelMission`); `runMissionDag` starts at line 427; its execution loop starts at line 443; current mission state is fetched at line 464; ready node is selected at line 527.

**Evidence:** `cancelMission()` updates the persisted mission status to `cancelled`, but the `runMissionDag()` loop does not check for that state before selecting and executing the next node or before marking the mission completed.

**Reproduction:** A temporary test created a three-node mission, paused node two inside its executor, called `cancelMission()`, then released node two. The runner still executed node three and returned `completed`. Final persisted state changed from `cancelled` back to `completed`.

**Impact:** An owner-visible cancellation is not authoritative. Work can continue after the UI says it was cancelled, and the final mission record can contradict the owner action.

**Recommendation:** Add cooperative cancellation checks before starting each node and before final completion. Pass an abort signal to long-running executors where supported. Make cancellation a terminal state that cannot be overwritten by a later completion write. Add an integration test that cancels during an in-flight executor and asserts no subsequent node starts and final status remains cancelled.

### P1 — Concurrent runners can execute the same mission node twice

**Location:** `ultron-core/ultron-missions/mission-supervisor.mjs:427` onward, especially the loop at line 443 and node selection/execution around lines 464–527.

**Evidence:** No per-mission execution lease or mutex is acquired before the DAG loop starts. Two callers can both read the same pending node and both execute it.

**Reproduction:** A temporary SQLite data directory was used with a one-node idempotent mission. Two `runMissionDag()` calls were started concurrently while the executor was held behind a gate. Both reached the executor. Result: `executorRuns=2`, `attempts=2`, and both runners returned `completed`.

**Impact:** Duplicate model calls, duplicated work, double cost, inconsistent checkpoints and potentially duplicated external operations if a node is incorrectly marked idempotent.

**Recommendation:** Introduce a per-mission lease/lock acquired atomically in persistent storage, not just an in-process boolean. A second runner should return an explicit `already_running` result. Include owner PID/session, heartbeat/expiry and crash recovery semantics. Add a concurrent-run regression test.

### P2 — Runtime health status is narrower than its name implies

**Location:** `ultron-core/ultron-runtime/gateway.mjs:153–164`.

**Evidence:** `failureRate` is calculated at line 153; `memoryPressure` at line 155; the top-level `status` is determined at lines 156–160 from kill-switch, memory pressure and disk headroom. Audit-chain validity, native-agent state, provider configuration and unresolved mission count are loaded later (lines 162–166), but do not affect the returned `status`.

**Impact:** The dashboard can show `healthy` even if the configured model is offline/unusable, the native agent is down, audit verification fails or missions need reconciliation. The current status is effectively a resource/kill-switch health indicator, not end-to-end operational readiness.

**Recommendation:** Separate `resourceHealth` from `operationalReadiness`. Readiness should report model probe/inference readiness, native agent, broker/companion, pending reconciliation, audit verification and subsystem health. Make required-component failures visible instead of silently labelling the whole system healthy.

### P2 — Configured local model does not fit the host's published resource profile

**Location:** `ultron-core/ultron-model-router/providers.mjs` provider resolution; `ultron-engines/ultron-local-llm/probe.mjs`; `ultron-engines/ultron-local-llm/server-helper.mjs` hardware profile; current provider state retrieved from `/api/state`.

**Evidence:** Current provider state is `mode=local`, model `qwen3.8-ultron:latest`, API base `http://127.0.0.1:11434/v1`. Ollama reports that model at approximately 25 GB. The host has 7.33 GB total RAM; the 8 GB profile sets a maximum model size near 3.1 GB and reports `allowLargeModel=false`. The Q2 model is about 8.7 GB and is also above the profile. The probe recommends smaller models around 1–2 GB.

**Impact:** Saved configuration is marked configured, but that only proves the fields exist and the Ollama endpoint is discoverable. It does not prove the selected model can complete a normal ULTRON tool-calling turn with adequate headroom. This can cause slowdowns, memory pressure or failed inference under desktop load.

**Recommendation:** Add a model-fit check to provider save/probe and show separate states: configured, endpoint reachable, model present, hardware fit and generation verified. Do not silently switch the owner's model; show a compatible recommendation and let the owner choose.

### P2 — Hybrid two-tier inference is currently a library/helper, not the live chat engine

**Location:** `ultron-engines/ultron-local-llm/hybrid-streamer.mjs:178` (`runTwoTierHybridTurn`); actual Control Center chat dispatch at `ultron-apps/ultron-control-center/server/server.mjs:139`.

**Evidence:** Repository call-site search found the hybrid turn function used in its tests and exported from the local-LLM index, but not called from the Control Center chat route. The live chat route calls `runAssistantTurn()`. The hybrid helper requires injected `fastInfer` and `deepInfer` callbacks; the production chat route does not provide them. The hybrid test uses fake inference callbacks.

**Impact:** The hybrid Tier 0 → Tier 1 → Tier 2 pipeline is not presently delivering live user chat. Test success proves routing logic with test doubles, not a live multi-model inference pipeline.

**Recommendation:** Either wire real inference adapters into the production chat route and add a real local integration test, or label this module experimental/not active in UI and project documentation until integrated.

### P2 — Python Skill Factory test contract is stale and breaks the Python suite

**Location:** `ultron-engines/ultron-antigravity-engine/ultron_agy/skill_factory.py:322–333`; stale expectation at `ultron-engines/ultron-antigravity-engine/tests/test_ultron_agy.py:213`.

**Evidence:** The implementation explicitly rejects a regression without overwriting the existing baseline. It returns `rolled_back=False` because no new candidate was persisted and no rollback operation was necessary; the result reason says “baseline retained.” The old test still asserts `reg.rolled_back is True`.

**Impact:** Python CI fails despite the implementation following the newer non-destructive baseline-retention behavior. This is a test-contract mismatch, not proof that the production skill record was damaged.

**Recommendation:** Update the test to assert `rolled_back=False`, verify the baseline version is still 1, and verify the degraded candidate did not replace it. Keep a separate test for the explicit `rollback_skill()` path where `rolled_back=True` is appropriate.

### P2 — Normal test command omits Python and native C++ validation

**Location:** root `package.json` test script; `ultron-engines/ultron-windows-native/CMakeLists.txt:39`.

**Evidence:** `npm test` runs JS checks and 16 JS test files, including the native-client integration via Node, but it does not run Python pytest or `ultron_win_test.exe`. CMake defines the native test executable, but no CTest registration was found. The Python test suite has to be run separately.

**Impact:** A green `npm test` does not mean the whole polyglot repository is green. This audit itself found a Python regression-test failure that the main command does not expose.

**Recommendation:** Add explicit scripts such as `test:python` and `test:native`, then add a `test:all` orchestrator that runs the supported checks in a safe order. Register the C++ executable with CTest if CMake/CTest is available in the build environment. Preserve an explicit skip reason for hardware/session-dependent capture checks.

### P2/P3 — Hermes memory export count overstates the number of items written

**Location:** `ultron-core/ultron-memory/hermes-sync.mjs:101` and `109`.

**Evidence:** The export loop writes only `allMemories.slice(0, 200)`, while the return object reports `exported: allMemories.length`.

**Impact:** Above 200 memories, operational metrics say more items were exported than were actually written to `ULTRON_SYNC.md`.

**Recommendation:** Return `exported: Math.min(allMemories.length, 200)` and add a separate `available`/total count. Add a test with more than 200 records.

### P2/P3 — Hermes custom skill sync can leave stale exported skill folders

**Location:** `ultron-core/ultron-memory/hermes-sync.mjs`, custom skill export loop around line 182.

**Evidence:** The sync writes current enabled ULTRON custom skills into `ultron-skills/ultron-custom/<slug>/SKILL.md`. The export path shown does not remove or reconcile old folders when a skill is deleted, renamed or disabled.

**Impact:** An old skill artifact can remain in the external runtime after its ULTRON source record is no longer enabled. The two systems can drift.

**Recommendation:** Maintain a manifest of ULTRON-owned exported skill paths and reconcile only those paths during sync. Do not recursively delete non-ULTRON folders. Add tests for rename, disable and delete cases.

### P2 — Documentation describes the external Assistant Runtime as the primary chat brain, but live Control Center chat uses the Core Orchestrator

**Location:** `README.md:11`, `ARCHITECTURE.md:36`, and `ultron-apps/ultron-control-center/server/server.mjs:139`.

**Evidence:** The docs call the separately installed Assistant Runtime the primary conversational agent. The actual `POST /api/chat` handler invokes ULTRON's `runAssistantTurn()` implementation in `ultron-core/ultron-orchestrator/agents.mjs`. Hermes is separately registered/queried for MCP and sync functionality; it is not invoked in this live chat handler.

**Impact:** The described system topology does not match the runtime path. This causes confusion when diagnosing which model, memory or agent actually handled a chat request.

**Recommendation:** Update the architecture docs to show Core Orchestrator + Model Router as the Control Center chat path, and document Hermes as a separately configured external runtime/MCP integration. If Hermes is intended to be primary, implement and test that route explicitly.

## Validation results

| Check | Result |
|---|---|
| JavaScript syntax | 52 files checked; 0 failures |
| Python syntax compilation | 18 files checked; 0 failures |
| PowerShell parser | 15 scripts checked; 0 failures |
| Python dependency consistency | `pip check`: no broken requirements |
| Full JavaScript suite | 17 stages passed; exit 0 |
| Native C++20 test executable | Passed; exit 0 |
| Native desktop full-screen capture | Blocked in this desktop session (DXGI/GDI error 5); HWND PrintWindow test passed |
| Python suites (Antigravity + MuJoCo) | 26 passed, 1 failed (stale Skill Factory assertion) |
| Markdown relative links | 0 missing local targets |
| Git whitespace check | Passed; only LF/CRLF informational warnings |
| Dependency reproducibility | No `package-lock.json` is present; npm cannot construct a lockfile-backed dependency snapshot |

Live runtime snapshot taken during audit: health status `healthy`, free RAM approximately 1.43 GB, Control Center RSS approximately 21 MB, audit-chain verification valid, native agent running, no mission reconciliation pending. Provider probe found Ollama at port 11434, but the configured 25 GB model was not generation-validated in this audit and does not fit the host's 8 GB resource profile.

## Overall conclusion

**ULTRON is a functional local single-user prototype with a meaningful set of tested desktop and orchestration features. It is not yet ready to be treated as a dependable unattended autonomous operator.** The two P1 mission-supervisor issues should be fixed before allowing long-running or mutation-capable mission workflows. Then correct the readiness model, align the configured model with available hardware, repair the stale Python test expectation, and connect or clearly mark the hybrid engine as experimental.

This report excludes privacy and security findings by request. It is an engineering correctness/reliability audit, not a certification or guarantee of production readiness.


