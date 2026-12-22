# Graph Report - ultron  (2026-12-15)

## Corpus Check
- 236 files · ~302,248 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 9 file(s) not represented in the graph (top: (none) 6, .Modelfile 2, .service 1)

## Summary
- 2765 nodes · 8164 edges · 130 communities (103 shown, 27 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 304 edges (avg confidence: 0.88)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `3d574649`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- UltronDesktopApp
- linux_agent.py
- server.mjs
- http-utils.mjs
- agents.mjs
- local-llm/index.mjs
- ULTRON
- app.js
- memory-gateway.mjs
- policy-engine.mjs
- server.mjs
- linux_mic_capture.py
- bridges.mjs
- memory-db.mjs
- AgentRuntimeManager
- macro-compiler.mjs
- system-graph.mjs
- Any
- FloatingOrbUltron
- council.py
- browser_snapshot
- tools.py
- tools.mjs
- bridge.mjs
- mode-store.mjs
- ULTRON Agent Memory & Operating Contract
- renderer.py
- live-event-bus-and-vad.test.mjs
- SkillFactory
- runMultiAgentTask
- gateway.mjs
- recovery.py
- ultron.sh script
- appendAuditEntry
- agent-registry.mjs
- PipeWirePulseClient
- adapters.mjs
- memory-db.mjs
- logEvent
- agent-runtime-manager.mjs
- docs/README.md
- InotifyWatcher
- AtspiLiveTreeTracker
- UltronCompositorService
- GitHub Linux CI Workflow
- Root Package Manifest
- build_ultron_policies
- ULTRON — Full Autonomous Windows Operator
- missions-and-skills.mjs
- linux-manager.mjs
- voice-service.mjs
- ecosystem-ui.js
- Orchestrator Specialist (`orchestrator`)
- Recovery Specialist (`recovery`)
- providers.mjs
- Coding Specialist (`coding`)
- Computer Specialist (`computer`)
- createAgentHandoff
- privileged-operations.mjs
- Daily Specialist (`daily`)
- Memory Specialist (`memory`)
- System Specialist (`system`)
- MprisController
- Vision Specialist (`vision`)
- Planner Specialist (`planner`)
- Research Specialist (`research`)
- Web Specialist (`web`)
- ULTRON 2D Desktop App Control
- native-and-agy.mjs
- ULTRON Privileged OS Broker + Desktop Companion + System Brain Graph
- process-monitor.mjs
- Antigravity Engine Pyproject
- Pydantic Dependency
- Pytest Dependency
- terminal-manager.mjs
- json
- ULTRON V2 — Master Upgrade Roadmap
- Verifier Specialist (`verifier`)
- MEMORY.md
- 5. Current Status & Phased Implementation Roadmap
- changes.mjs
- ULTRON — Shared Brain, Five Independent Personal Agents Architecture
- mode-policy.mjs
- 3. Logical architecture
- ULTRON System Brain — Persistent Architecture Graph
- ULTRON Change Log
- agent-skills.mjs
- ULTRON Adaptive Recovery and Self-Improvement
- goal-dag-planner.mjs
- ULTRON Security Model (Ubuntu Linux V2)
- searchMemory
- ULTRON — শুরু করার গাইড
- computeArgsHash
- ref_node_crypto
- ULTRON Engineering Delegation
- ULTRON Linux Setup & Operations Guide
- ULTRON Mirage Vision Integration
- install-extension.sh
- hermes-sync.mjs
- BrainInferenceQueue
- ULTRON Engineering Engine
- podman-sandbox.sh
- approval-flow.test.mjs
- MCP Integration
- ULTRON Linux Voice Engine
- parseToolCallsFromMessage
- coding/README.md
- core/README.md
- friday/SKILL.md
- jarvis/SKILL.md
- prerona/SKILL.md
- research/README.md
- system/README.md
- native-client.mjs
- ultron/SKILL.md
- config/README.md
- UnixSocketIpcServer
- core-tools.mjs
- daily-os-tools.mjs
- install-systemd-service.sh
- setup-ubuntu-control.sh
- agent-constitution.mjs
- AGENTS.md
- sample-project/README.md
- Ultrons.Security/README.md
- google-antigravity>=0.1.24
- LenovoAcpiController
- owner-profile.mjs

## God Nodes (most connected - your core abstractions)
1. `executeToolRaw()` - 106 edges
2. `server` - 100 edges
3. `appendAuditEntry()` - 84 edges
4. `UltronDesktopApp` - 70 edges
5. `logEvent()` - 62 edges
6. `getMemoryDb()` - 61 edges
7. `updateJson()` - 48 edges
8. `getExecutionModeSync()` - 47 edges
9. `handleMissionAndSkillRoutes()` - 45 edges
10. `readJson()` - 40 edges

## Surprising Connections (you probably didn't know these)
- `Windows Agent, localized routing and mission resume — 2026-11-30` --references--> `resumePersistedMission()`  [INFERRED]
  Ultrons.Architecture/docs/privileged-bridges.md → Ultrons.Brain/orchestrator/agents.mjs
- `Forbidden Tools` --references--> `browser_eval()`  [INFERRED]
  Ultrons.Agents/profiles/orchestrator/AGENT.md → Ultrons.Execution/tools/browser-automation.mjs
- `Forbidden Tools` --references--> `browser_eval()`  [INFERRED]
  Ultrons.Agents/profiles/recovery/AGENT.md → Ultrons.Execution/tools/browser-automation.mjs
- `Forbidden Tools` --references--> `browser_eval()`  [INFERRED]
  Ultrons.Agents/profiles/research/AGENT.md → Ultrons.Execution/tools/browser-automation.mjs
- `Requirements` --references--> `browser_open()`  [INFERRED]
  Ultrons.Architecture/docs/install-linux.md → Ultrons.Execution/tools/browser-automation.mjs

## Import Cycles
- None detected.

## Communities (130 total, 27 thin omitted)

### Community 0 - "UltronDesktopApp"
Cohesion: 0.06
Nodes (21): api_request(), UltronDesktopApp, call(), done(), submit(), submit(), call(), done() (+13 more)

### Community 1 - "linux_agent.py"
Cohesion: 0.05
Nodes (96): Completed & Verified on Live Ubuntu Laptop, _active_remotedesktop_session(), _app_dbus_actions(), _atspi_state_has(), _attach_screenshot_fallback(), _bitmask_names(), _char_to_keysym(), _clipboard_set_text() (+88 more)

### Community 2 - "server.mjs"
Cohesion: 0.11
Nodes (26): AGENT_ALIASES, AGENT_IDENTITIES, AGENT_TTS_PROFILES, ALIAS_ALT_PATTERN, aliasAppearsInText(), ALL_ALIAS_ENTRIES, CALL_PHRASE_RE, escapeRegExp() (+18 more)

### Community 3 - "http-utils.mjs"
Cohesion: 0.16
Nodes (15): HOST, initLocalApiToken(), isAllowedHost(), isAllowedOrigin(), isKillSwitchActive(), KILL_SWITCH_PATH, MAX_BODY, MIME (+7 more)

### Community 4 - "agents.mjs"
Cohesion: 0.10
Nodes (39): resolveProvider(), buildAgentIdentityPrompt(), buildCompactLocalSystemPrompt(), buildPromptToolFallbackSystem(), classifyAgentIntentWithLlm(), COMPACT_TOOL_RULES, compactToolSchema(), completion() (+31 more)

### Community 5 - "local-llm/index.mjs"
Cohesion: 0.13
Nodes (29): discoverHybridModels(), getHybridEngineStatus(), GGUF_STREAMER_EXE, readGgufMagicSync(), streamGgufSequentially(), assessLocalModelFit(), discoverLocalServer(), DISCOVERY_PORTS (+21 more)

### Community 6 - "ULTRON"
Cohesion: 0.22
Nodes (10): Control Center (ultron-apps), Core Orchestrator (ultron-core), 2D Desktop App Control (desktop-control.mjs), ULTRON Engineering Engine (ultron-code-engine), Linux Native Engine (linux_agent.py), Local LLM Engine (ultron-local-llm), ULTRON, Voice Engine (linux_mic_capture.py) (+2 more)

### Community 7 - "app.js"
Cohesion: 0.07
Nodes (71): addMessage(), AGENT_TTS_CLIENT_PROFILES, api(), applyVoiceEntry(), browserCloseBtn, chatStorageKey(), clearChatBtn, connectVoiceSse() (+63 more)

### Community 8 - "memory-gateway.mjs"
Cohesion: 0.14
Nodes (34): Design invariants, assertNoSensitiveSecret(), authorizeMemoryHandoff(), ensureColumns(), ensureGatewaySchema(), extractDeterministicTriples(), getAgentMemoryStats(), hasVerificationEvidence() (+26 more)

### Community 9 - "policy-engine.mjs"
Cohesion: 0.12
Nodes (25): ALLOWLISTED_AUTONOMOUS_ELEVATED_BINS, assertNoSymlinkSync(), AUTONOMOUS_BLOCKED_SHELL_CATEGORIES, AUTONOMOUS_USER_FILE_SCOPES, checkProtectedOperation(), checkWorkspaceBoundary(), classifyToolRisk(), containsSensitiveFileRef() (+17 more)

### Community 10 - "server.mjs"
Cohesion: 0.12
Nodes (44): getAutoMacroDetectorStatus(), getProviderReadiness(), getPublicProviderConfig(), saveProviderConfig(), getPrimaryAgentPolicy(), runPrimaryAgentTurn(), classifyAgentIntentSmart(), classifyEcosystemIntent() (+36 more)

### Community 11 - "linux_mic_capture.py"
Cohesion: 0.13
Nodes (13): _compute_spectrum_24(), _get_whisper_model(), _is_auxiliary_stt_enabled(), LinuxMicStream, list_devices(), listen_once(), LocalAdaptiveVad, LocalWakeWordDetector (+5 more)

### Community 12 - "bridges.mjs"
Cohesion: 0.21
Nodes (23): currentGraph(), getSystemGraphStatus(), readSystemGraphSvg(), searchSystemGraph(), listAppAdapters(), isBrowserOpen(), executeTool(), resolveSafeEditorFile() (+15 more)

### Community 13 - "memory-db.mjs"
Cohesion: 0.11
Nodes (14): PENDING_ROOT, SHARED_LOCK_FILES, writeQueues, rootsOverride, risky, valid, profilePath, completed (+6 more)

### Community 14 - "AgentRuntimeManager"
Cohesion: 0.07
Nodes (12): EcosystemEventBus, emitEcosystemEvent(), emitOsEvent(), onEcosystemEvent(), AgentRuntimeInstance, AgentRuntimeManager, clearEcosystemManifestCacheForTest(), getPrimaryAgentSpec() (+4 more)

### Community 15 - "macro-compiler.mjs"
Cohesion: 0.14
Nodes (25): compiling, hasSensitiveField(), isSuccessfulResult(), normalizeText(), observeSuccessfulWorkflow(), READ_ONLY_TOOLS, SAFE_APP_ACTIONS, stableStringify() (+17 more)

### Community 16 - "system-graph.mjs"
Cohesion: 0.08
Nodes (40): ALLOWED_EXT, capabilityNames(), defaultOperationalState(), discoverFiles(), GRAPH_DIR, GRAPH_FILE, GRAPH_RUNTIME_FILE, groupFor() (+32 more)

### Community 18 - "FloatingOrbUltron"
Cohesion: 0.10
Nodes (9): api_request(), _default_data_dir(), FloatingOrbUltron, work(), work(), loop_api_fallback(), loop_direct(), notify_off() (+1 more)

### Community 19 - "council.py"
Cohesion: 0.08
Nodes (21): _get_unused_port(), isolated_env(), test_control_center_local_model_wiring(), test_council_subagents_activate_when_local_provider_ready(), test_probe_discovery_and_unreachable_prompt(), test_council_configs_and_subagents_validate(), build_ultron_agent_config(), check_provider_readiness() (+13 more)

### Community 20 - "browser_snapshot"
Cohesion: 0.06
Nodes (83): Forbidden Tools, Forbidden Tools, Forbidden Tools, Forbidden Tools, Forbidden Tools, Available Tools, Forbidden Tools, Forbidden Tools (+75 more)

### Community 21 - "tools.py"
Cohesion: 0.09
Nodes (30): isolated_data_dir(), test_automatic_agent_cannot_read_clipboard(), test_linux_perceive_power_metrics_uia_and_screen_grab(), test_linux_send_action_volume_media_mouse_dry_run(), test_linux_send_action_window_lifecycle_focus_and_uia_routing(), test_live_keyboard_input_requires_explicit_target_hwnd(), test_minimized_target_blocked_and_expected_hwnd_forwarded(), get_agy_sessions_dir() (+22 more)

### Community 22 - "tools.mjs"
Cohesion: 0.09
Nodes (28): searchLinuxFiles(), walkSearch(), ALLOWED_TEXT_EXTS, analyzeCodeAndDeps(), walk(), gitIntelligence(), parseFailureDiagnostics(), patchWorkspaceFile() (+20 more)

### Community 23 - "bridge.mjs"
Cohesion: 0.11
Nodes (32): ALLOWED_EXTENSIONS, CODE_ENGINE_EXE, collectTextFiles(), walk(), copySelfSourceToSandbox(), createSelfReviewPacket(), getChangedSelfFiles(), getEngineeringStatus() (+24 more)

### Community 24 - "mode-store.mjs"
Cohesion: 0.18
Nodes (11): toolDefinitions, enqueueFileOp(), ensureStore(), withSharedFileLock(), writeJson(), writeJsonUnsafe(), recoverCorruptModeConfig(), enginePathEntries (+3 more)

### Community 25 - "ULTRON Agent Memory & Operating Contract"
Cohesion: 0.06
Nodes (32): 10. Instructions to every future ULTRON engineering agent, 1. Product identity and north-star goal, 2. Operating principles, 3.1 Desktop perception (eyes), 3.2 Desktop action (hands), 3.3 Application adapters, 3.4 File and project operations, 3.5 Windows system administration (+24 more)

### Community 26 - "renderer.py"
Cohesion: 0.05
Nodes (28): build_scene_spec(), default_scene_option(), make_fixed_camera(), make_free_camera(), _make_png_bytes(), make_tracking_camera(), render_all_modes(), render_depth() (+20 more)

### Community 27 - "live-event-bus-and-vad.test.mjs"
Cohesion: 0.10
Nodes (22): agentEventBus, PRIORITY_RANK, VALID_ECOSYSTEM_EVENTS, enableNativeEventStream(), onNativeOsEvent(), getOsEventDaemonStatus(), hasBin(), NativeUbuntuOsEventDaemon (+14 more)

### Community 28 - "SkillFactory"
Cohesion: 0.20
Nodes (9): test_skill_factory_isolated_subprocess_versioning_and_degradation(), test_skill_factory_sandbox_benchmark_and_rollback(), main(), append_audit(), utc_now(), _check_self_improvement_safety(), SkillBenchmarkResult, SkillFactory (+1 more)

### Community 29 - "runMultiAgentTask"
Cohesion: 0.16
Nodes (21): getAgentDefinition(), resolveAgentRole(), getRegistryRoleInstruction(), getResumeRoleAllowlist(), resolveRegistrySpec(), resumePersistedMission(), runMultiAgentTask(), normalizeTaskType() (+13 more)

### Community 30 - "gateway.mjs"
Cohesion: 0.11
Nodes (23): agentRuntimeManager, assessMemoryPressure(), checkHermesGatewayProcess(), getAssistantRuntimeStatus(), getHermesBinaryPath(), getStartupLifecycleStatus(), LOGS_DIR, rotateLogsIfNeeded() (+15 more)

### Community 31 - "recovery.py"
Cohesion: 0.08
Nodes (19): test_5tier_memory_fts_and_audit_chain(), test_adaptive_recovery_strategy_graph_and_anti_loop(), build_council_subagents(), _classify_outcome(), connect_db(), get_ranked_strategies(), normalize_tier(), record_strategy_outcome() (+11 more)

### Community 32 - "ultron.sh script"
Cohesion: 0.10
Nodes (15): PATH, ultron.sh script, PATH, check-health.sh script, launch-desktop-ui.sh script, ULTRON_URL, PATH, preflight.sh script (+7 more)

### Community 33 - "appendAuditEntry"
Cohesion: 0.21
Nodes (26): approveSkillActivation(), assertSafeSelfImprovement(), backupDir(), BANNED_CONTENT_PATTERNS, execFileAsync, findActiveSkill(), listSkillVersions(), normalizeSteps() (+18 more)

### Community 34 - "agent-registry.mjs"
Cohesion: 0.09
Nodes (35): authorizeAgentHandoff(), listV2SpecialistAgents(), resolveV2Agent(), V2_SPECIALIST_AGENTS, APP_ROOT, applyCentralPolicyCeiling(), authorizeRoleHandoff(), CANONICAL_TOOL_ALIASES (+27 more)

### Community 35 - "PipeWirePulseClient"
Cohesion: 0.11
Nodes (14): _cvolume_percent(), _decode_prop(), _make_cvolume(), _PaChannelMap, _PaCvolume, _PaSampleSpec, _PaServerInfo, _PaSinkInfo (+6 more)

### Community 36 - "adapters.mjs"
Cohesion: 0.10
Nodes (26): APP_ADAPTERS, ACTIONS, AUTONOMOUS_DENIED_KEY_COMBOS, AUTONOMOUS_EXTRA_KEY_COMBOS, captureFallbackScreenshot(), cleanText(), isAllowedKeyCombo(), KEY_COMBOS (+18 more)

### Community 37 - "memory-db.mjs"
Cohesion: 0.09
Nodes (43): applyReplannedDag(), isKillSwitchActive(), recordMissionNodeTrace(), runMissionDag(), verifyNodeExecution(), acquireMissionLease(), appendAgentConversationMessage(), appendAgentMessage() (+35 more)

### Community 38 - "logEvent"
Cohesion: 0.15
Nodes (31): getAdaptiveRecoveryStats(), getRecoveryStrategyCandidates(), keyFor(), normalizeCategory(), recordRecoveryOutcome(), RECOVERY_STRATEGY_CATALOG, registerLearnedRecoveryStrategy(), scoreRow() (+23 more)

### Community 39 - "agent-runtime-manager.mjs"
Cohesion: 0.15
Nodes (10): AUTONOMOUS_MESSAGE_EVENTS, ECOSYSTEM_MANIFEST_PATH, MAX_AGENT_RECOVERY_RETRIES, MAX_AUTONOMOUS_MESSAGE_QUEUE, PRIMARY_AGENT_IDS, missionArtifacts, taskDispatcher, WORKSPACE_ROOT (+2 more)

### Community 40 - "docs/README.md"
Cohesion: 0.13
Nodes (10): 2026-11-30 remote verification addendum, Deliberately not enabled, Engineering tools, Hardware note, ULTRON Capability Map, Architecture & Core Systems, Getting Started & Installation, Roadmap (+2 more)

### Community 41 - "InotifyWatcher"
Cohesion: 0.19
Nodes (4): _default_fts_db_path(), InotifyWatcher, _is_ignored_dir(), _is_transient_or_sensitive_file()

### Community 42 - "AtspiLiveTreeTracker"
Cohesion: 0.12
Nodes (3): AtspiLiveTreeTracker, DirectOsApi, Tier1NervousSystem

### Community 43 - "UltronCompositorService"
Cohesion: 0.11
Nodes (7): isWindowMaximized(), maximizeWindow(), serializeWindow(), SKIP_WINDOW_TYPES, UltronCompositorExtension, UltronCompositorService, unmaximizeWindow()

### Community 44 - "GitHub Linux CI Workflow"
Cohesion: 0.12
Nodes (16): jobs, linux-verification, runs-on, steps, name, on, pull_request, push (+8 more)

### Community 45 - "Root Package Manifest"
Cohesion: 0.12
Nodes (16): description, engines, node, name, private, scripts, check, self-test (+8 more)

### Community 46 - "build_ultron_policies"
Cohesion: 0.10
Nodes (8): isolated_data_dir(), test_kill_switch_and_desktop_hardware_lock(), test_personal_autonomous_policies_allow_safe_work_and_block_destructive_ops(), test_tools_diagnostics_and_native_perceive(), acquire_desktop_hardware_lock(), build_ultron_policies(), _is_dangerous_shell_command(), KillSwitchGuardHook

### Community 47 - "ULTRON — Full Autonomous Windows Operator"
Cohesion: 0.10
Nodes (20): 10. Security and privacy, 11. Hardware/resource budget, 12. Phased implementation and exit criteria, 13. Definition of Done, 1. Executive goal, 2. Existing implementation to preserve, 4. Desktop agent and protocol, 5. Application adapter registry (+12 more)

### Community 49 - "missions-and-skills.mjs"
Cohesion: 0.19
Nodes (21): cancelMission(), nowIso(), reconcileInterruptedMissionsOnStartup(), reconcileMissionNode(), saveNodeCheckpoint(), syncMissionToTasksJson(), updateMissionStatus(), assertValidSkillId() (+13 more)

### Community 50 - "linux-manager.mjs"
Cohesion: 0.14
Nodes (18): ALLOWED_SPD_VOICE_TYPES, BLOCKED_L5_ACTIONS, CACHEABLE_CATEGORIES, DEFAULT_ULTRON_VOICE, dnsProbeNode(), executeLinuxSystemAction(), inspectCategory(), inspectCategoryCached() (+10 more)

### Community 51 - "voice-service.mjs"
Cohesion: 0.10
Nodes (33): getSessionActiveAgent(), setSessionActiveAgent(), getNativeOsSnapshot(), assertKillSwitchInactive(), broadcastVoiceEvent(), detectScriptLanguage(), ensureHardwareDaemonStarted(), KILL_SWITCH_PATH (+25 more)

### Community 52 - "ecosystem-ui.js"
Cohesion: 0.24
Nodes (17): applySnapshot(), bindControls(), connectStream(), fetchSnapshot(), initNeuralCanvas(), frame(), inspectAgentSummary(), loadAgentDashboard() (+9 more)

### Community 53 - "Orchestrator Specialist (`orchestrator`)"
Cohesion: 0.12
Nodes (15): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Forbidden Tools, Identity, Input Schema, Max Risk Level (+7 more)

### Community 54 - "Recovery Specialist (`recovery`)"
Cohesion: 0.12
Nodes (16): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Forbidden Tools, Handoff Protocol, Identity, Input Schema (+8 more)

### Community 55 - "providers.mjs"
Cohesion: 0.08
Nodes (25): freeOtherOllamaModels(), getLoadedOllamaModels(), getOrCreateLocalSecretKey(), modelMatchesList(), normalizeLocalApiBase(), protect(), reveal(), revealCache (+17 more)

### Community 56 - "Coding Specialist (`coding`)"
Cohesion: 0.12
Nodes (15): Available Tools, Coding Specialist (`coding`), Escalation Conditions, Execution Budget, Failure Handling, Handoff Protocol, Identity, Input Schema (+7 more)

### Community 57 - "Computer Specialist (`computer`)"
Cohesion: 0.13
Nodes (14): Available Tools, Computer Specialist (`computer`), Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level (+6 more)

### Community 58 - "createAgentHandoff"
Cohesion: 0.22
Nodes (11): Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol (+3 more)

### Community 59 - "privileged-operations.mjs"
Cohesion: 0.25
Nodes (17): isKillSwitchActiveSync(), consumeVerifiedPolicyDecision(), controlServiceThroughBroker(), execFileAsync, hasCommand(), isServicePermitted(), PRIVILEGED_ELEVATION_POLICY, PRIVILEGED_SERVICE_ALLOWLISTS (+9 more)

### Community 60 - "Daily Specialist (`daily`)"
Cohesion: 0.13
Nodes (14): Available Tools, Daily Specialist (`daily`), Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level (+6 more)

### Community 61 - "Memory Specialist (`memory`)"
Cohesion: 0.13
Nodes (14): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level, Memory Access Scope (+6 more)

### Community 62 - "System Specialist (`system`)"
Cohesion: 0.13
Nodes (14): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level, Memory Access Scope (+6 more)

### Community 64 - "Vision Specialist (`vision`)"
Cohesion: 0.13
Nodes (14): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level, Memory Access Scope (+6 more)

### Community 65 - "Planner Specialist (`planner`)"
Cohesion: 0.13
Nodes (14): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level, Memory Access Scope (+6 more)

### Community 66 - "Research Specialist (`research`)"
Cohesion: 0.13
Nodes (14): Escalation Conditions, Execution Budget, Failure Handling, Forbidden Tools, Identity, Input Schema, Max Risk Level, Memory Access Scope (+6 more)

### Community 67 - "Web Specialist (`web`)"
Cohesion: 0.14
Nodes (13): Escalation Conditions, Execution Budget, Failure Handling, Forbidden Tools, Identity, Input Schema, Max Risk Level, Memory Access Scope (+5 more)

### Community 68 - "ULTRON 2D Desktop App Control"
Cohesion: 0.15
Nodes (12): Current architecture, Inspect an app, Known limitations, Purpose, Read a UIA control, Registered application profiles, Reliability and control rules, Set a UIA value and verify readback (+4 more)

### Community 69 - "native-and-agy.mjs"
Cohesion: 0.24
Nodes (17): getWaylandPortalStatus(), pollDesktopEvents(), releaseNativeInputs(), runNativeAgentCommand(), withDesktopInputLock(), AGY_ENGINE_ROOT, AGY_PYTHON_EXE, assertKillSwitchInactive() (+9 more)

### Community 70 - "ULTRON Privileged OS Broker + Desktop Companion + System Brain Graph"
Cohesion: 0.17
Nodes (12): Action Audit Log, Architecture, Build, Control Center integration, Current Broker action set, Install / update / remove, Known limitations, Recovery Engine (+4 more)

### Community 71 - "process-monitor.mjs"
Cohesion: 0.22
Nodes (13): getNativeProcessSnapshot(), normalizeProcessName(), persistState(), poll(), readProcessSnapshot(), startProcessMonitor(), state, STATE_FILE (+5 more)

### Community 75 - "terminal-manager.mjs"
Cohesion: 0.35
Nodes (10): appendSessionOutput(), executeTerminalSession(), formatSessionSummary(), killSessionInternal(), listTerminalSessions(), pruneOldSessions(), resolvePythonBin(), resolveTerminalCwd() (+2 more)

### Community 76 - "json"
Cohesion: 0.08
Nodes (13): acquire_json_file_lock(), _acquire_named_lock(), DesktopLockTimeout, _is_pid_alive(), _find_cached_mirage_weights(), main(), _run_worker(), test_mirage_does_not_download_a_second_model_without_explicit_download_opt_in() (+5 more)

### Community 77 - "ULTRON V2 — Master Upgrade Roadmap"
Cohesion: 0.18
Nodes (10): 14-item upgrade checklist, Definition of Done, Dynamic planner, Execution evidence, Implemented foundations, Memory Gateway, Recommended order, Specialist model profiles (+2 more)

### Community 78 - "Verifier Specialist (`verifier`)"
Cohesion: 0.12
Nodes (15): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Handoff Protocol, Identity, Input Schema, Max Risk Level (+7 more)

### Community 79 - "MEMORY.md"
Cohesion: 0.18
Nodes (10): 2026-11-30 — Safe reload and lifecycle follow-up, 2026-12-01 — 2D app-control hardening complete, 2026-12-01 — 2D desktop control phase, 2026-12-05 — Persistent Administrator startup policy, 2026-12-05 — ULTRON V2 continuation checkpoint, 2026-12-13 — Full Linux-Only Migration Checkpoint, Deployment status — 2026-11-30, Deployment status — 2026-11-30 (continued ULTRON audit) (+2 more)

### Community 80 - "5. Current Status & Phased Implementation Roadmap"
Cohesion: 0.13
Nodes (14): 1. Core Vision & Design Principles, 2. The 5-Agent Single-Brain System, 3. How ULTRON Works End-to-End, 4. Security & Autonomous Control Contract, 5. Current Status & Phased Implementation Roadmap, A. Input & Perception Layer (Always-On Nervous System), B. Zero-Screenshot-First 4-Tier GUI & Execution Pipeline, C. Persistent Terminal Control (`terminal_session`) (+6 more)

### Community 81 - "changes.mjs"
Cohesion: 0.33
Nodes (9): buildUnifiedDiff(), lcsOps(), splitLines(), assertSafeSelfEditPath(), buildPendingChangeView(), handleChangeRoutes(), inFlightChanges, resolveChangeTarget() (+1 more)

### Community 82 - "ULTRON — Shared Brain, Five Independent Personal Agents Architecture"
Cohesion: 0.22
Nodes (8): 1. Core Architectural Principle ("Shared Brain, Independent Personalities"), 2. Three-Layer Breakdown, 3. Dual Mode Governance & Hard Security Invariants, 4. Memory Namespaces, Storage & Verification, 5. Domain-Separated Repository Layout (`Ultrons.*`), Layer 1: Agent Identity Layer (`Ultrons.Brain/orchestrator/agent-identity.mjs`, `prerona-companion.mjs`), Layer 2: Personal Conversation Layer (`Ultrons.Brain/runtime/conversation-store.mjs`, `Ultrons.Memory/store/memory-db.mjs`, `Ultrons.Interface/control-center/server/server.mjs`, `web/ecosystem-ui.js`), ULTRON — Shared Brain, Five Independent Personal Agents Architecture

### Community 83 - "mode-policy.mjs"
Cohesion: 0.20
Nodes (16): actionClassFor(), AUTONOMY_LEVELS, BLAST_RADIUS, consumeMissionLease(), describeMissionLeaseAction(), MISSION_LEASE_CLASSES, MISSION_LEASE_LIMITS, normalizeClasses() (+8 more)

### Community 84 - "3. Logical architecture"
Cohesion: 0.25
Nodes (8): 3.1 Control plane, 3.2 Intelligence plane — single Brain Model, 3.3 Mission plane, 3.4 Policy plane, 3.5 Execution plane, 3.6 Agent operating constitution (“mentality”), 3.7 Learning plane, 3. Logical architecture

### Community 85 - "ULTRON System Brain — Persistent Architecture Graph"
Cohesion: 0.25
Nodes (7): Current integration test, Indexing rules, Purpose, Runtime integration, Storage, Trust and limitations, ULTRON System Brain — Persistent Architecture Graph

### Community 86 - "ULTRON Change Log"
Cohesion: 0.29
Nodes (6): Adaptive Strategy & Self-Recovery Engine, ULTRON Change Log, Full Linux-Only Migration & Windows Removal (2026-12-13), Zero-Token Skill Macro JIT (macro-compiler.mjs), 5-Tier SQLite FTS5 & SHA-256 Audit Chain (memory-db.mjs), System Brain Graph & Operational Telemetry (system-graph.mjs)

### Community 87 - "agent-skills.mjs"
Cohesion: 0.21
Nodes (15): AGENT_SKILL_BUNDLES, AGENT_SKILL_FOLDER_MAP, ensureAgentSkillCatalog(), filterSkillsForAgent(), getDynamicAgentSkillPrompt(), listAgentSkills(), loadAgentSkillMarkdowns(), matchSkillsForTurn() (+7 more)

### Community 88 - "ULTRON Adaptive Recovery and Self-Improvement"
Cohesion: 0.25
Nodes (7): 2026-11-30 — Final reload and ULTRON Engineering Engine runtime attempt, Adaptive recovery ("Never Give Up"), Resource gates, Self-improvement, ULTRON Adaptive Recovery and Self-Improvement, Validation, isExternalReviewExplicitlyRequested()

### Community 89 - "goal-dag-planner.mjs"
Cohesion: 0.26
Nodes (12): ALLOWED_KINDS, ALLOWED_RISK, ALLOWED_ROLES, balancedJsonCandidates(), parseGoalPlanPayload(), toMissionNodes(), validateGoalDag(), buildDeterministicSteps() (+4 more)

### Community 90 - "ULTRON Security Model (Ubuntu Linux V2)"
Cohesion: 0.25
Nodes (7): Central Policy Engine & Dual Execution Modes (`Ultrons.Security/policy/`), Local dashboard & Control Center, Operational rule, Owner-Authorized Scoped Privilege Elevation (`sudo` & PolicyKit Broker), Project Workspaces & Wayland Boundaries, Protected Non-Bypassable Denylist (Always Blocked), ULTRON Security Model (Ubuntu Linux V2)

### Community 91 - "searchMemory"
Cohesion: 0.46
Nodes (8): getAllActiveMemoryRows(), itemMatchesScopePolicy(), recallMemoryTEMPRAsync(), recentRecallSnapshot(), resolveMemoryScopePolicy(), retrieveMemoryContext(), rowWithMetadata(), searchMemory()

### Community 92 - "ULTRON — শুরু করার গাইড"
Cohesion: 0.29
Nodes (6): ULTRON — শুরু করার গাইড, বর্তমান সীমাবদ্ধতা, ১. Dashboard চালু করো, ২. Model configure করো, ৩. Assistant Runtime-এর সঙ্গে Engineering Engine যুক্ত করো, ৪. Project memory

### Community 93 - "computeArgsHash"
Cohesion: 0.32
Nodes (12): canonicalJson(), computeArgsHash(), consumeApprovalToken(), ensureTokenTable(), extractTokenString(), getHmacSecret(), initializedDbs, issueApprovalToken() (+4 more)

### Community 94 - "ref_node_crypto"
Cohesion: 0.09
Nodes (15): writeAtomic(), centralBrainQueue, cloudBrainQueue, PRIORITY_WEIGHTS, activeAbortControllers, DEFAULT_MISSION_BUDGETS, allowedNativeCall, blockedFunctionTag (+7 more)

### Community 95 - "ULTRON Engineering Delegation"
Cohesion: 0.33
Nodes (5): Available MCP server and tools, Delegation rules, Result handling, ULTRON Engineering Delegation, Write policy

### Community 96 - "ULTRON Linux Setup & Operations Guide"
Cohesion: 0.29
Nodes (6): Quick start, Requirements, Running tests on Linux, Runtime data and secret protection, ULTRON Linux Setup & Operations Guide, Windows-only vs Linux behavior

### Community 97 - "ULTRON Mirage Vision Integration"
Cohesion: 0.33
Nodes (5): Install (inside the existing ULTRON virtual environment), Limitations, Node usage, Single-Brain deployment policy, ULTRON Mirage Vision Integration

### Community 99 - "hermes-sync.mjs"
Cohesion: 0.12
Nodes (29): addMemoryRecord(), bootstrapMemoryDbFromJson(), buildFtsMatchQuery(), buildSemanticVector(), classifyMemoryOutcome(), cosineSimilarity(), deterministicLegacyMemoryId(), ensureLegacyMemoryBackup() (+21 more)

### Community 101 - "ULTRON Engineering Engine"
Cohesion: 0.40
Nodes (4): Exposed tools, External executable, Safety properties, ULTRON Engineering Engine

### Community 102 - "podman-sandbox.sh"
Cohesion: 0.70
Nodes (4): build_common_args(), require_podman(), podman-sandbox.sh script, usage()

### Community 103 - "approval-flow.test.mjs"
Cohesion: 0.40
Nodes (3): absoluteFile, localToken, PKG

### Community 104 - "MCP Integration"
Cohesion: 0.50
Nodes (3): Engineering server, MCP Integration, Troubleshooting

### Community 106 - "parseToolCallsFromMessage"
Cohesion: 0.43
Nodes (7): collectFallbackCandidates(), extractBalancedJsonCandidates(), normalizeParsedToolCandidate(), parseToolCallsFromMessage(), stripMarkdownFence(), tryParseAllJsonCandidates(), tryParseJsonLenient()

### Community 114 - "native-client.mjs"
Cohesion: 0.09
Nodes (36): analyzeDesktopWithMirage(), getMirageStatus(), PYTHON, runWorker(), WORKER, buildReleaseArgs(), dispatchEmergencyReleaseAsync(), dispatchEmergencyReleaseSync() (+28 more)

### Community 119 - "core-tools.mjs"
Cohesion: 0.29
Nodes (3): CORE_TOOL_DEFINITIONS, CORE_TOOL_MAPPINGS, mappings

### Community 120 - "daily-os-tools.mjs"
Cohesion: 0.09
Nodes (40): acquirePackageInstallLock(), APP_PRESETS, assertCleanRelativePath(), assertNotSensitiveFileName(), AUTONOMOUS_EXTRA_SCOPES, cachedApps, CLI_ANYTHING_ROOT, CLI_HUB_ENV (+32 more)

### Community 123 - "agent-constitution.mjs"
Cohesion: 0.43
Nodes (5): AGENT_CONSTITUTION, AGENT_CONSTITUTION_VERSION, buildAgentSystemPrompt(), buildAgentIdentitySafePrompt(), prompt

### Community 129 - "owner-profile.mjs"
Cohesion: 0.48
Nodes (6): updateOwnerProfile(), cleanStr(), cleanStringList(), DEFAULT_OWNER_PROFILE, normalizeProfile(), saveOwnerProfile()

## Knowledge Gaps
- **21 isolated node(s):** `./Ultrons.Execution/desktop/native-client.mjs`, `PATH`, `PATH`, `ULTRON_URL`, `PATH` (+16 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 925 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **27 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Computer Specialist (`computer`)` connect `Computer Specialist (`computer`)` to `createAgentHandoff`, `browser_snapshot`?**
  _High betweenness centrality (0.348) - this node is a cross-community bridge._
- **What connects `./Ultrons.Execution/desktop/native-client.mjs`, `PATH`, `PATH` to the rest of the system?**
  _21 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `UltronDesktopApp` be split into smaller, more focused modules?**
  _Cohesion score 0.055040197897340756 - nodes in this community are weakly interconnected._
- **Why does `linux_perceive()` connect `tools.py` to `linux_mic_capture.py`, `json`, `build_ultron_policies`, `council.py`, `Computer Specialist (`computer`)`, `recovery.py`?**
  _High betweenness centrality (0.338) - this node is a cross-community bridge._
- **Should `linux_agent.py` be split into smaller, more focused modules?**
  _Cohesion score 0.05131917631917632 - nodes in this community are weakly interconnected._
- **Why does `Available Tools` connect `Computer Specialist (`computer`)` to `tools.py`?**
  _High betweenness centrality (0.338) - this node is a cross-community bridge._
- **Should `server.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.10804597701149425 - nodes in this community are weakly interconnected._