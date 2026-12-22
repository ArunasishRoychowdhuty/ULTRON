# Graph Report - ultron  (2026-12-16)

## Corpus Check
- 220 files · ~286,003 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 10 file(s) not represented in the graph (top: (none) 7, .Modelfile 2, .service 1)

## Summary
- 2487 nodes · 7212 edges · 136 communities (110 shown, 26 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 251 edges (avg confidence: 0.89)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `3d574649`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- ultron_pty.rs
- native-fast/index.mjs
- redactSecrets
- ultron_minimal.py
- agents.mjs
- local-llm/index.mjs
- ULTRON
- app.js
- memory-gateway.mjs
- policy-engine.mjs
- server.mjs
- linux_mic_capture.py
- linux_agent.py
- memory-db.mjs
- agent-runtime-manager.mjs
- ultron_fast.c
- system-graph.mjs
- Any
- FloatingOrbUltron
- providers.mjs
- macro-compiler.mjs
- lib.rs
- tools.mjs
- bridge.mjs
- bridges.mjs
- ULTRON Agent Memory & Operating Contract
- sys
- live-event-bus-and-vad.test.mjs
- server
- agent-identity.mjs
- ULTRON — শুরু করার গাইড
- mission-supervisor.mjs
- ultron.sh script
- appendAuditEntry
- agent-registry.mjs
- PipeWirePulseClient
- adapters.mjs
- companion.mjs
- auto-macro-detector.mjs
- pipewire_pulse.py
- docs/README.md
- InotifyWatcher
- AtspiLiveTreeTracker
- UltronCompositorService
- GitHub Linux CI Workflow
- Root Package Manifest
- mode-store.mjs
- ULTRON — Full Autonomous Windows Operator
- execution-contract.mjs
- core-tools.mjs
- linux-manager.mjs
- voice-service.mjs
- ecosystem-ui.js
- Orchestrator Specialist (`orchestrator`)
- Recovery Specialist (`recovery`)
- agent-runtime-manager.mjs
- Coding Specialist (`coding`)
- Computer Specialist (`computer`)
- sys_fs.rs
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
- AgentRuntimeInstance
- ULTRON Privileged OS Broker + Desktop Companion + System Brain Graph
- mode-store.mjs
- createProactiveEngine
- Pydantic Dependency
- Pytest Dependency
- terminal-manager.mjs
- proactive-engine.mjs
- ULTRON V2 — Master Upgrade Roadmap
- Verifier Specialist (`verifier`)
- MEMORY.md
- 5. Current Status & Phased Implementation Roadmap
- executeToolRaw
- ULTRON — Shared Brain, Five Independent Personal Agents Architecture
- missions-and-skills.mjs
- 3. Logical architecture
- ULTRON System Brain — Persistent Architecture Graph
- ULTRON Change Log
- agent-skills.mjs
- ULTRON Adaptive Recovery and Self-Improvement
- changes.mjs
- ULTRON Security Model (Ubuntu Linux V2)
- createAgentHandoff
- ULTRON Linux Setup & Operations Guide
- computeArgsHash
- TaskDispatcher
- ULTRON Engineering Delegation
- agent-pipeline.test.mjs
- build.sh
- install-extension.sh
- EcosystemEventBus
- ultron_fast
- ULTRON Engineering Engine
- podman-sandbox.sh
- ecosystem-mission.mjs
- listAgentMessages
- ULTRON Linux Voice Engine
- searchMemoryFTS
- fs_scan.rs
- runAssistantTurn
- friday/SKILL.md
- jarvis/SKILL.md
- prerona/SKILL.md
- logEvent
- listAuditEntries
- native-client.mjs
- ultron/SKILL.md
- config/README.md
- UnixSocketIpcServer
- ref_node_child_process
- daily-os-tools.mjs
- install-systemd-service.sh
- setup-ubuntu-control.sh
- runMultiAgentTask
- AGENTS.md
- sample-project/README.md
- Ultrons.Security/README.md
- google-antigravity>=0.1.24
- LenovoAcpiController
- tier1_nervous.py
- conversation-store.mjs
- slice
- agent-constitution.mjs
- parseToolCallsFromMessage
- BrainInferenceQueue
- crypto.rs
- events.rs

## God Nodes (most connected - your core abstractions)
1. `server` - 100 edges
2. `appendAuditEntry()` - 84 edges
3. `executeToolRaw()` - 74 edges
4. `getMemoryDb()` - 66 edges
5. `logEvent()` - 60 edges
6. `getExecutionModeSync()` - 47 edges
7. `updateJson()` - 43 edges
8. `handleMissionAndSkillRoutes()` - 41 edges
9. `readJson()` - 39 edges
10. `runMultiAgentTask()` - 36 edges

## Surprising Connections (you probably didn't know these)
- `Requirements` --references--> `browser_open()`  [INFERRED]
  Ultrons.Architecture/docs/install-linux.md → Ultrons.Execution/tools/browser-automation.mjs
- `Forbidden Tools` --references--> `browser_eval()`  [INFERRED]
  Ultrons.Agents/profiles/orchestrator/AGENT.md → Ultrons.Execution/tools/browser-automation.mjs
- `Forbidden Tools` --references--> `browser_eval()`  [INFERRED]
  Ultrons.Agents/profiles/recovery/AGENT.md → Ultrons.Execution/tools/browser-automation.mjs
- `Forbidden Tools` --references--> `browser_eval()`  [INFERRED]
  Ultrons.Agents/profiles/research/AGENT.md → Ultrons.Execution/tools/browser-automation.mjs
- `4. Memory Namespaces, Storage & Verification` --references--> `authorizeMemoryHandoff()`  [INFERRED]
  Ultrons.Architecture/ARCHITECTURE.md → Ultrons.Memory/store/memory-gateway.mjs

## Import Cycles
- None detected.

## Communities (136 total, 26 thin omitted)

### Community 0 - "ultron_pty.rs"
Cohesion: 0.13
Nodes (25): b64_encode(), chdir(), close(), dup2(), emit_json(), execvp(), _exit(), fork() (+17 more)

### Community 1 - "native-fast/index.mjs"
Cohesion: 0.21
Nodes (19): nativeBatchCosineTopK(), nativeCosineSimilarity(), nativeEmbed128(), backfillMemoryEmbeddings(), buildLocalDenseVector(), DEFAULT_EMBED_MODEL, DEFAULT_OLLAMA_BASE, denseCosineSimilarity() (+11 more)

### Community 2 - "redactSecrets"
Cohesion: 0.47
Nodes (6): appendAgentMessage(), redactSecrets(), rowToAgentMessage(), serializeTraceJson(), upsertAgentRuntimeState(), authorizeMemoryHandoff()

### Community 3 - "ultron_minimal.py"
Cohesion: 0.16
Nodes (3): _default_data_dir(), main(), _read_local_api_token()

### Community 4 - "agents.mjs"
Cohesion: 0.15
Nodes (19): buildPromptToolFallbackSystem(), COMPACT_TOOL_RULES, CORE_MAPPED_LEGACY_NAMES, endpoint(), executeCompletion(), fetchCompletion(), fetchCompletionStream(), LINUX_AGENT_TOOL_NAMES (+11 more)

### Community 5 - "local-llm/index.mjs"
Cohesion: 0.13
Nodes (29): discoverHybridModels(), getHybridEngineStatus(), GGUF_STREAMER_EXE, readGgufMagicSync(), runTwoTierHybridTurn(), streamGgufSequentially(), assessLocalModelFit(), discoverLocalServer() (+21 more)

### Community 6 - "ULTRON"
Cohesion: 0.22
Nodes (10): Control Center (ultron-apps), Core Orchestrator (ultron-core), 2D Desktop App Control (desktop-control.mjs), ULTRON Engineering Engine (ultron-code-engine), Linux Native Engine (linux_agent.py), Local LLM Engine (ultron-local-llm), ULTRON, Voice Engine (linux_mic_capture.py) (+2 more)

### Community 7 - "app.js"
Cohesion: 0.08
Nodes (70): addMessage(), AGENT_TTS_CLIENT_PROFILES, api(), applyVoiceEntry(), browserCloseBtn, chatStorageKey(), clearChatBtn, connectVoiceSse() (+62 more)

### Community 8 - "memory-gateway.mjs"
Cohesion: 0.12
Nodes (43): Design invariants, nativeSparseTrigramTopK(), getMemoryStats(), assertNoSensitiveSecret(), collectGraphHopBoosts(), ensureColumns(), ensureGatewaySchema(), extractDeterministicTriples() (+35 more)

### Community 9 - "policy-engine.mjs"
Cohesion: 0.12
Nodes (25): WORKSPACE_ROOT, ALLOWLISTED_AUTONOMOUS_ELEVATED_BINS, assertNoSymlinkSync(), AUTONOMOUS_BLOCKED_SHELL_CATEGORIES, AUTONOMOUS_USER_FILE_SCOPES, checkProtectedOperation(), checkWorkspaceBoundary(), classifyToolRisk() (+17 more)

### Community 10 - "server.mjs"
Cohesion: 0.11
Nodes (20): stopRuntimeWatchdog(), stopProactiveEngine(), killSessionInternal(), shutdownTerminalSessions(), bodyJson(), HOST, initLocalApiToken(), isAllowedHost() (+12 more)

### Community 11 - "linux_mic_capture.py"
Cohesion: 0.13
Nodes (15): _compute_spectrum_24_pcm(), _frame_stats(), _get_whisper_model(), _is_auxiliary_stt_enabled(), LinuxMicStream, list_devices(), listen_once(), _load_rust_audio() (+7 more)

### Community 12 - "linux_agent.py"
Cohesion: 0.05
Nodes (96): Completed & Verified on Live Ubuntu Laptop, _active_remotedesktop_session(), _app_dbus_actions(), _atspi_state_has(), _attach_screenshot_fallback(), _bitmask_names(), _char_to_keysym(), _clipboard_set_text() (+88 more)

### Community 13 - "memory-db.mjs"
Cohesion: 0.10
Nodes (22): CATEGORY_TO_TIER, closeMemoryDb(), LEGACY_MEMORY_BACKUP_PATH, LEGACY_MEMORY_JSON_PATH, MEMORY_TIERS, resetMemoryDbForTest(), DB_PATH, PENDING_ROOT (+14 more)

### Community 14 - "agent-runtime-manager.mjs"
Cohesion: 0.18
Nodes (7): startAutonomousBackgroundMission(), emitEcosystemEvent(), AgentRuntimeManager, clearEcosystemManifestCacheForTest(), getPrimaryAgentSpec(), loadEcosystemManifest(), getAgentMemoryStats()

### Community 15 - "ultron_fast.c"
Cohesion: 0.25
Nodes (18): build_idx_score_array(), bv_ensure(), bv_push_str(), bv_push_u32(), dup_napi_str(), Init(), js_batch_top_k(), js_cosine() (+10 more)

### Community 16 - "system-graph.mjs"
Cohesion: 0.10
Nodes (33): ALLOWED_EXT, capabilityNames(), currentGraph(), defaultOperationalState(), discoverFiles(), getSystemGraphStatus(), GRAPH_DIR, GRAPH_FILE (+25 more)

### Community 18 - "FloatingOrbUltron"
Cohesion: 0.11
Nodes (7): api_request(), FloatingOrbUltron, work(), work(), loop_api_fallback(), loop_direct(), notify_off()

### Community 19 - "providers.mjs"
Cohesion: 0.15
Nodes (22): freeOtherOllamaModels(), getLoadedOllamaModels(), getOrCreateLocalSecretKey(), modelMatchesList(), normalizeLocalApiBase(), probeLocalModel(), protect(), resolveProvider() (+14 more)

### Community 20 - "macro-compiler.mjs"
Cohesion: 0.26
Nodes (14): compileSkillMacro(), listSkillMacros(), matchSkillMacro(), MUTATING_MACRO_TOOLS, normalizeText(), runCompiledMacro(), SAFE_MACRO_TOOLS, validateMacroSteps() (+6 more)

### Community 21 - "lib.rs"
Cohesion: 0.16
Nodes (15): PA_VOLUME_NORM, ultron_audio_frame_stats(), ultron_audio_spectrum_24(), ultron_pa_cvolume_percent(), ultron_pa_cvolume_raw(), ultron_scan_proc_debug_ports(), ultron_scan_proc_full(), BILINGUAL_GROUPS (+7 more)

### Community 22 - "tools.mjs"
Cohesion: 0.11
Nodes (23): searchLinuxFiles(), walkSearch(), SYSTEM_CATEGORIES, ALLOWED_TEXT_EXTS, analyzeCodeAndDeps(), walk(), gitIntelligence(), parseFailureDiagnostics() (+15 more)

### Community 23 - "bridge.mjs"
Cohesion: 0.13
Nodes (29): 2026-11-30 — Final reload and ULTRON Engineering Engine runtime attempt, ALLOWED_EXTENSIONS, CODE_ENGINE_EXE, collectTextFiles(), walk(), copySelfSourceToSandbox(), createSelfReviewPacket(), getChangedSelfFiles() (+21 more)

### Community 24 - "bridges.mjs"
Cohesion: 0.17
Nodes (22): readSystemGraphSvg(), listAppAdapters(), assertKillSwitchInactive(), getVoiceStatus(), listenOnceLinuxMicrophone(), listLinuxMicrophones(), probeLinuxMicrophone(), recordVoiceTranscript() (+14 more)

### Community 25 - "ULTRON Agent Memory & Operating Contract"
Cohesion: 0.06
Nodes (32): 10. Instructions to every future ULTRON engineering agent, 1. Product identity and north-star goal, 2. Operating principles, 3.1 Desktop perception (eyes), 3.2 Desktop action (hands), 3.3 Application adapters, 3.4 File and project operations, 3.5 Windows system administration (+24 more)

### Community 27 - "live-event-bus-and-vad.test.mjs"
Cohesion: 0.19
Nodes (12): agentEventBus, nativeParseOsEvent(), getOsEventDaemonStatus(), hasBin(), NativeUbuntuOsEventDaemon, osEventDaemon, parseDbusNotificationBlock(), parseUdevBatteryBlock() (+4 more)

### Community 28 - "server"
Cohesion: 0.17
Nodes (26): getProviderReadiness(), getPublicProviderConfig(), listV2SpecialistAgents(), listAgentDefinitions(), loadAgentRegistry(), getUnifiedEcosystemStatus(), getBrainRuntimeStatus(), assessMemoryPressure() (+18 more)

### Community 29 - "agent-identity.mjs"
Cohesion: 0.17
Nodes (15): AGENT_ALIASES, AGENT_IDENTITIES, AGENT_TTS_PROFILES, ALIAS_ALT_PATTERN, aliasAppearsInText(), ALL_ALIAS_ENTRIES, buildAgentIdentityPrompt(), CALL_PHRASE_RE (+7 more)

### Community 30 - "ULTRON — শুরু করার গাইড"
Cohesion: 0.29
Nodes (6): ULTRON — শুরু করার গাইড, বর্তমান সীমাবদ্ধতা, ১. Dashboard চালু করো, ২. Model configure করো, ৩. Assistant Runtime-এর সঙ্গে Engineering Engine যুক্ত করো, ৪. Project memory

### Community 31 - "mission-supervisor.mjs"
Cohesion: 0.17
Nodes (27): activeAbortControllers, applyReplannedDag(), cancelMission(), DEFAULT_MISSION_BUDGETS, isKillSwitchActive(), mapDagRow(), mapMissionRow(), nowIso() (+19 more)

### Community 32 - "ultron.sh script"
Cohesion: 0.10
Nodes (15): PATH, ultron.sh script, PATH, check-health.sh script, launch-desktop-ui.sh script, ULTRON_URL, PATH, preflight.sh script (+7 more)

### Community 33 - "appendAuditEntry"
Cohesion: 0.21
Nodes (27): approveSkillActivation(), assertSafeSelfImprovement(), backupDir(), BANNED_CONTENT_PATTERNS, execFileAsync, findActiveSkill(), listSkillVersions(), normalizeSteps() (+19 more)

### Community 34 - "agent-registry.mjs"
Cohesion: 0.10
Nodes (31): authorizeAgentHandoff(), V2_SPECIALIST_AGENTS, APP_ROOT, applyCentralPolicyCeiling(), authorizeRoleHandoff(), CANONICAL_TOOL_ALIASES, canonicalizeToolName(), CENTRAL_ROLE_POLICIES (+23 more)

### Community 35 - "PipeWirePulseClient"
Cohesion: 0.15
Nodes (9): _cvolume_percent(), _decode_prop(), _load_rust_pulse_math(), _make_cvolume(), _PaCvolume, PipeWirePulseClient, on_si(), on_sink() (+1 more)

### Community 36 - "adapters.mjs"
Cohesion: 0.10
Nodes (26): APP_ADAPTERS, ACTIONS, AUTONOMOUS_DENIED_KEY_COMBOS, AUTONOMOUS_EXTRA_KEY_COMBOS, captureFallbackScreenshot(), cleanText(), isAllowedKeyCombo(), KEY_COMBOS (+18 more)

### Community 37 - "companion.mjs"
Cohesion: 0.22
Nodes (11): getDesktopCompanionStatus(), recentForegroundWindows, recordForegroundWindow(), refreshDesktopCompanion(), startDesktopCompanion(), stopDesktopCompanion(), inspectLinuxSystem(), toolDefinitions (+3 more)

### Community 38 - "auto-macro-detector.mjs"
Cohesion: 0.26
Nodes (11): compiling, getAutoMacroDetectorStatus(), hasSensitiveField(), isSuccessfulResult(), normalizeText(), observeSuccessfulWorkflow(), READ_ONLY_TOOLS, SAFE_APP_ACTIONS (+3 more)

### Community 39 - "pipewire_pulse.py"
Cohesion: 0.18
Nodes (6): _PaChannelMap, _PaSampleSpec, _PaServerInfo, _PaSinkInfo, _PaSinkInputInfo, _PaSourceInfo

### Community 40 - "docs/README.md"
Cohesion: 0.13
Nodes (10): 2026-11-30 remote verification addendum, Deliberately not enabled, Engineering tools, Hardware note, ULTRON Capability Map, Architecture & Core Systems, Getting Started & Installation, Roadmap (+2 more)

### Community 41 - "InotifyWatcher"
Cohesion: 0.18
Nodes (4): _default_fts_db_path(), InotifyWatcher, _is_ignored_dir(), _is_transient_or_sensitive_file()

### Community 43 - "UltronCompositorService"
Cohesion: 0.11
Nodes (7): isWindowMaximized(), maximizeWindow(), serializeWindow(), SKIP_WINDOW_TYPES, UltronCompositorExtension, UltronCompositorService, unmaximizeWindow()

### Community 44 - "GitHub Linux CI Workflow"
Cohesion: 0.12
Nodes (16): jobs, linux-verification, runs-on, steps, name, on, pull_request, push (+8 more)

### Community 45 - "Root Package Manifest"
Cohesion: 0.12
Nodes (16): description, engines, node, name, private, scripts, check, self-test (+8 more)

### Community 46 - "mode-store.mjs"
Cohesion: 0.23
Nodes (12): AUTONOMY_LEVELS, BLAST_RADIUS, MISSION_LEASE_CLASSES, MISSION_LEASE_LIMITS, describeExecutionMode(), getExecutionMode(), MODE_FILE, normalizeExecutionMode() (+4 more)

### Community 47 - "ULTRON — Full Autonomous Windows Operator"
Cohesion: 0.10
Nodes (20): 10. Security and privacy, 11. Hardware/resource budget, 12. Phased implementation and exit criteria, 13. Definition of Done, 1. Executive goal, 2. Existing implementation to preserve, 4. Desktop agent and protocol, 5. Application adapter registry (+12 more)

### Community 48 - "execution-contract.mjs"
Cohesion: 0.33
Nodes (9): updateSystemGraphOperationalState(), classifyToolIdempotency(), executeWithContract(), EXECUTION_CONTRACT_VERSION, normalizeCheck(), recordExecutionTrace(), safeErrorCode(), traceActionName() (+1 more)

### Community 49 - "core-tools.mjs"
Cohesion: 0.18
Nodes (7): isYoutubeCall(), resolveAssistantCall(), safeParseToolArguments(), CORE_TOOL_DEFINITIONS, CORE_TOOL_MAPPINGS, mappings, resolveCoreToolCall()

### Community 50 - "linux-manager.mjs"
Cohesion: 0.15
Nodes (12): ALLOWED_SPD_VOICE_TYPES, autonomousSystemRecover(), BLOCKED_L5_ACTIONS, CACHEABLE_CATEGORIES, DEFAULT_ULTRON_VOICE, dnsProbeNode(), inspectCategory(), inspectCategoryCached() (+4 more)

### Community 51 - "voice-service.mjs"
Cohesion: 0.12
Nodes (28): getAgentVoiceProfile(), executeLinuxSystemAction(), resolveVoiceAudioCachePath(), runSpawnWithCancel(), validateGsettingsTarget(), broadcastVoiceEvent(), createChunkedSpeechStream(), detectScriptLanguage() (+20 more)

### Community 52 - "ecosystem-ui.js"
Cohesion: 0.24
Nodes (17): applySnapshot(), bindControls(), connectStream(), fetchSnapshot(), initNeuralCanvas(), frame(), inspectAgentSummary(), loadAgentDashboard() (+9 more)

### Community 53 - "Orchestrator Specialist (`orchestrator`)"
Cohesion: 0.12
Nodes (15): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Forbidden Tools, Identity, Input Schema, Max Risk Level (+7 more)

### Community 54 - "Recovery Specialist (`recovery`)"
Cohesion: 0.12
Nodes (16): Available Tools, Escalation Conditions, Execution Budget, Failure Handling, Forbidden Tools, Handoff Protocol, Identity, Input Schema (+8 more)

### Community 55 - "agent-runtime-manager.mjs"
Cohesion: 0.09
Nodes (19): PRIORITY_RANK, VALID_ECOSYSTEM_EVENTS, agentRuntimeManager, AUTONOMOUS_MESSAGE_EVENTS, ECOSYSTEM_MANIFEST_PATH, MAX_AGENT_RECOVERY_RETRIES, MAX_AUTONOMOUS_MESSAGE_QUEUE, PRIMARY_AGENT_IDS (+11 more)

### Community 56 - "Coding Specialist (`coding`)"
Cohesion: 0.12
Nodes (15): Available Tools, Coding Specialist (`coding`), Escalation Conditions, Execution Budget, Failure Handling, Handoff Protocol, Identity, Input Schema (+7 more)

### Community 57 - "Computer Specialist (`computer`)"
Cohesion: 0.13
Nodes (14): Available Tools, Computer Specialist (`computer`), Escalation Conditions, Execution Budget, Failure Handling, Identity, Input Schema, Max Risk Level (+6 more)

### Community 58 - "sys_fs.rs"
Cohesion: 0.12
Nodes (10): IN_CLOSE_WRITE, IN_CREATE, IN_DELETE, IN_DELETE_SELF, IN_ISDIR, IN_MOVED_FROM, IN_MOVED_TO, is_transient_or_sensitive() (+2 more)

### Community 59 - "privileged-operations.mjs"
Cohesion: 0.21
Nodes (20): isKillSwitchActiveSync(), consumeVerifiedPolicyDecision(), controlServiceThroughBroker(), execFileAsync, getPrivilegedBrokerStatus(), hasCommand(), isServicePermitted(), PRIVILEGED_ELEVATION_POLICY (+12 more)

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

### Community 70 - "ULTRON Privileged OS Broker + Desktop Companion + System Brain Graph"
Cohesion: 0.17
Nodes (12): Action Audit Log, Architecture, Build, Control Center integration, Current Broker action set, Install / update / remove, Known limitations, Recovery Engine (+4 more)

### Community 71 - "mode-store.mjs"
Cohesion: 0.18
Nodes (11): enqueueFileOp(), ensureStore(), isPidAlive(), withSharedFileLock(), writeJson(), writeJsonUnsafe(), recoverCorruptModeConfig(), enginePathEntries (+3 more)

### Community 72 - "createProactiveEngine"
Cohesion: 0.29
Nodes (13): briefTaskSummary(), createProactiveEngine(), canTriggerOsRule(), ensureLoaded(), getStatus(), handleOsEvent(), notify(), persist() (+5 more)

### Community 75 - "terminal-manager.mjs"
Cohesion: 0.21
Nodes (12): appendSessionOutput(), executeTerminalSession(), formatSessionSummary(), listTerminalSessions(), pruneOldSessions(), resolveTerminalCwd(), sessions, APP_ROOT (+4 more)

### Community 76 - "proactive-engine.mjs"
Cohesion: 0.31
Nodes (7): DEFAULT_STATE, execFileAsync, readActivePowerProfile(), setLinuxPowerProfile(), switchLinuxPowerSaver(), e2eWorkspaceDir, execFileAsync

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

### Community 81 - "executeToolRaw"
Cohesion: 0.05
Nodes (89): Forbidden Tools, Forbidden Tools, Forbidden Tools, Forbidden Tools, Forbidden Tools, Available Tools, Forbidden Tools, Forbidden Tools (+81 more)

### Community 82 - "ULTRON — Shared Brain, Five Independent Personal Agents Architecture"
Cohesion: 0.22
Nodes (8): 1. Core Architectural Principle ("Shared Brain, Independent Personalities"), 2. Three-Layer Breakdown, 3. Dual Mode Governance & Hard Security Invariants, 4. Memory Namespaces, Storage & Verification, 5. Domain-Separated Repository Layout (`Ultrons.*`), Layer 1: Agent Identity Layer (`Ultrons.Brain/orchestrator/agent-identity.mjs`, `prerona-companion.mjs`), Layer 2: Personal Conversation Layer (`Ultrons.Brain/runtime/conversation-store.mjs`, `Ultrons.Memory/store/memory-db.mjs`, `Ultrons.Interface/control-center/server/server.mjs`, `web/ecosystem-ui.js`), ULTRON — Shared Brain, Five Independent Personal Agents Architecture

### Community 83 - "missions-and-skills.mjs"
Cohesion: 0.17
Nodes (22): resumePersistedMission(), normalizeTaskType(), routeTask(), SAFE_MODES, SPECIALIST_TYPES, TYPE_ALIASES, validateTask(), safeString() (+14 more)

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
Cohesion: 0.33
Nodes (5): Adaptive recovery ("Never Give Up"), Resource gates, Self-improvement, ULTRON Adaptive Recovery and Self-Improvement, Validation

### Community 89 - "changes.mjs"
Cohesion: 0.31
Nodes (9): nativeUnifiedDiff(), buildUnifiedDiff(), assertSafeSelfEditPath(), buildPendingChangeView(), handleChangeRoutes(), inFlightChanges, resolveChangeTarget(), atomicRename() (+1 more)

### Community 90 - "ULTRON Security Model (Ubuntu Linux V2)"
Cohesion: 0.25
Nodes (7): Central Policy Engine & Dual Execution Modes (`Ultrons.Security/policy/`), Local dashboard & Control Center, Operational rule, Owner-Authorized Scoped Privilege Elevation (`sudo` & PolicyKit Broker), Project Workspaces & Wayland Boundaries, Protected Non-Bypassable Denylist (Always Blocked), ULTRON Security Model (Ubuntu Linux V2)

### Community 91 - "createAgentHandoff"
Cohesion: 0.21
Nodes (12): Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol, Handoff Protocol (+4 more)

### Community 92 - "ULTRON Linux Setup & Operations Guide"
Cohesion: 0.29
Nodes (6): Quick start, Requirements, Running tests on Linux, Runtime data and secret protection, ULTRON Linux Setup & Operations Guide, Windows-only vs Linux behavior

### Community 93 - "computeArgsHash"
Cohesion: 0.32
Nodes (12): canonicalJson(), computeArgsHash(), consumeApprovalToken(), ensureTokenTable(), extractTokenString(), getHmacSecret(), initializedDbs, issueApprovalToken() (+4 more)

### Community 94 - "TaskDispatcher"
Cohesion: 0.27
Nodes (3): getMissionArtifacts(), storeMissionArtifact(), TaskDispatcher

### Community 95 - "ULTRON Engineering Delegation"
Cohesion: 0.33
Nodes (5): Available MCP server and tools, Delegation rules, Result handling, ULTRON Engineering Delegation, Write policy

### Community 96 - "agent-pipeline.test.mjs"
Cohesion: 0.29
Nodes (6): allowedNativeCall, blockedFunctionTag, blockedNativeCall, blockedToolTag, narrowToolSet, server

### Community 99 - "EcosystemEventBus"
Cohesion: 0.21
Nodes (4): EcosystemEventBus, emitOsEvent(), getPrunedOsContext(), onEcosystemEvent()

### Community 101 - "ULTRON Engineering Engine"
Cohesion: 0.40
Nodes (4): Exposed tools, External executable, Safety properties, ULTRON Engineering Engine

### Community 102 - "podman-sandbox.sh"
Cohesion: 0.70
Nodes (4): build_common_args(), require_podman(), podman-sandbox.sh script, usage()

### Community 103 - "ecosystem-mission.mjs"
Cohesion: 0.16
Nodes (24): classifyAgentIntentWithLlm(), completion(), runPrimaryAgentTurn(), classifyAgentIntentSmart(), classifyEcosystemIntent(), handlePreronaConversation(), inspectWorkspaceWithFriday(), mapRoleToAgent() (+16 more)

### Community 104 - "listAgentMessages"
Cohesion: 0.33
Nodes (4): subscribeEcosystemEvents(), listAgentMessages(), listTaskTraces(), rowToTaskTrace()

### Community 106 - "searchMemoryFTS"
Cohesion: 0.21
Nodes (15): addMemoryRecord(), bootstrapMemoryDbFromJson(), buildFtsMatchQuery(), classifyMemoryOutcome(), deterministicLegacyMemoryId(), ensureLegacyMemoryBackup(), escapeSqlLike(), listMemories() (+7 more)

### Community 107 - "fs_scan.rs"
Cohesion: 0.26
Nodes (8): is_code_sensitive(), is_user_sensitive(), json_esc(), mtime_ms(), ultron_list_user_dir(), ultron_scan_desktop_apps(), ultron_walk_code_files(), write_str()

### Community 108 - "runAssistantTurn"
Cohesion: 0.16
Nodes (15): buildCompactLocalSystemPrompt(), compactToolSchema(), expandLocalizedIntent(), extractReadableText(), formatLiveOsContext(), getRegistryRoleInstruction(), isLinuxAgentIntent(), isLinuxMutationIntent() (+7 more)

### Community 112 - "logEvent"
Cohesion: 0.16
Nodes (26): getAdaptiveRecoveryStats(), getRecoveryStrategyCandidates(), keyFor(), normalizeCategory(), recordRecoveryOutcome(), RECOVERY_STRATEGY_CATALOG, registerLearnedRecoveryStrategy(), scoreRow() (+18 more)

### Community 113 - "listAuditEntries"
Cohesion: 0.67
Nodes (3): listAuditEntries(), getModeSwitchAuditLog(), getPrivilegedOperationsSnapshot()

### Community 114 - "native-client.mjs"
Cohesion: 0.10
Nodes (47): buildReleaseArgs(), dispatchEmergencyReleaseAsync(), dispatchEmergencyReleaseSync(), drainPendingWaiters(), enableNativeEventStream(), ensureUnixSocketConnection(), FAST_TIER1_COMMANDS, getDesktopActorStatus() (+39 more)

### Community 119 - "ref_node_child_process"
Cohesion: 0.10
Nodes (9): absoluteFile, localToken, PKG, absSampleFile, server, unloadedRequests, notepadTmpPath, sampleTmpDir (+1 more)

### Community 120 - "daily-os-tools.mjs"
Cohesion: 0.05
Nodes (64): getNativeProcessSnapshot(), nativeListUserDir(), nativeScanDesktopApps(), nativeScanProcRss(), nativeVerifyAuditBatch(), NODE_ADDON, parseJsonOrNull(), RUST_SRC (+56 more)

### Community 123 - "runMultiAgentTask"
Cohesion: 0.15
Nodes (25): getAgentDefinition(), getPrimaryAgentPolicy(), resolveAgentRole(), getResumeRoleAllowlist(), resolveRegistrySpec(), runMultiAgentTask(), ALLOWED_KINDS, ALLOWED_RISK (+17 more)

### Community 135 - "conversation-store.mjs"
Cohesion: 0.18
Nodes (23): normalizePrimaryAgentId(), clearAgentChatHistory(), clearSessionActiveAgent(), compactAgentConversationHistory(), extractConversationTopic(), getAgentChatHistory(), getAgentTurnContextHistory(), getAllAgentConversationSummaries() (+15 more)

### Community 136 - "slice"
Cohesion: 0.27
Nodes (7): lcs_ops(), OpKind, Add, Del, Same, split_owned(), ultron_unified_diff()

### Community 137 - "agent-constitution.mjs"
Cohesion: 0.43
Nodes (5): AGENT_CONSTITUTION, AGENT_CONSTITUTION_VERSION, buildAgentSystemPrompt(), buildAgentIdentitySafePrompt(), prompt

### Community 138 - "parseToolCallsFromMessage"
Cohesion: 0.43
Nodes (7): collectFallbackCandidates(), extractBalancedJsonCandidates(), normalizeParsedToolCandidate(), parseToolCallsFromMessage(), stripMarkdownFence(), tryParseAllJsonCandidates(), tryParseJsonLenient()

### Community 141 - "crypto.rs"
Cohesion: 0.53
Nodes (5): K, read_u32_le(), sha256_bytes(), sha256_hex(), ultron_verify_audit_batch()

### Community 142 - "events.rs"
Cohesion: 0.60
Nodes (5): contains_any_ci(), json_escape(), parse_dbus_strings(), ultron_parse_os_event(), write_out()

## Knowledge Gaps
- **24 isolated node(s):** `ultron_fast`, `Add`, `Del`, `Same`, `PATH` (+19 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 830 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **26 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `browser_open()` connect `executeToolRaw` to `ULTRON Linux Setup & Operations Guide`, `tools.mjs`?**
  _High betweenness centrality (0.025) - this node is a cross-community bridge._
- **What connects `ultron_fast`, `Add`, `Del` to the rest of the system?**
  _24 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `ultron_pty.rs` be split into smaller, more focused modules?**
  _Cohesion score 0.13368983957219252 - nodes in this community are weakly interconnected._
- **Why does `ULTRON V2 — Master Upgrade Roadmap` connect `ULTRON V2 — Master Upgrade Roadmap` to `memory-gateway.mjs`?**
  _High betweenness centrality (0.022) - this node is a cross-community bridge._
- **Should `local-llm/index.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.13109243697478992 - nodes in this community are weakly interconnected._
- **Why does `Design invariants` connect `memory-gateway.mjs` to `BrainInferenceQueue`, `ULTRON V2 — Master Upgrade Roadmap`?**
  _High betweenness centrality (0.021) - this node is a cross-community bridge._
- **Should `app.js` be split into smaller, more focused modules?**
  _Cohesion score 0.07511737089201878 - nodes in this community are weakly interconnected._