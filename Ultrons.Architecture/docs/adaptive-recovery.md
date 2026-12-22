# ULTRON Adaptive Recovery and Self-Improvement

Updated: 2026-11-30

## Adaptive recovery ("Never Give Up")

ULTRON records each recovery method by mission role/category, including attempt count, successes, failures, success percentage, last failure, and recent history. Candidate selection ranks methods using historical outcomes plus exploration, while excluding methods already tried in the same recovery chain.

Built-in methods include:
- Inspect current state and verify whether the previous action partially completed.
- Switch to a different tool or native API.
- Switch interaction surface, such as UI Automation versus an app adapter.
- Reduce the task to a smaller independently verifiable operation.
- Diagnose a dependency such as permissions, connectivity, or resource pressure.
- Re-plan the execution order and postconditions.

After built-in candidates are exhausted, the recovery model may propose a genuinely new reusable method. ULTRON validates the proposal against the Catastrophic Destructive Guard and kill-switch, persists it in the learned strategy catalog, and records its future outcomes. Learned strategies are available to later missions and are ranked by their measured results.

This is deliberately not an infinite retry loop. Missions have a finite retry and runtime budget (default maximum 8 retries), and only idempotent steps may be replayed automatically. A potentially non-idempotent operation—such as a transaction, install, send, or destructive action—requires state reconciliation and explicit reconciliation before it can be repeated. The Emergency Kill-Switch and Catastrophic Destructive Guard always take precedence over retrying.

## Self-improvement

The self-improvement tool asks ULTRON Engineering Engine to work on a disposable copy of ULTRON source. Its editable source scope is limited to:
- `Ultrons.Execution/`
- `Ultrons.Interface/control-center/`
- `Ultrons.Execution/engines/`
- `Ultrons.Tests/`

It does not include user data, local model/provider settings, credentials, browser profiles, startup tasks, or the live storage directory.

The pipeline is:
1. Copy the eligible source into a disposable scratch workspace.
2. Ask ULTRON Engineering Engine to implement the requested source change in that copy only.
3. Start a separate read-only review invocation. It must return an explicit `VERDICT: PASS` or `VERDICT: CHANGES_REQUIRED`; the reviewer is instructed not to edit files, and any reviewer-side sandbox modification blocks staging.
4. When changes are required, allow one repair invocation and one second review. If the second review does not pass, discard the sandbox proposal.
5. Run syntax checks and trusted baseline tests against the sandbox source.
6. Generate a sanitized review packet and apply the verified diffs with backup and rollback records in the Control Center Recent Changes history.
7. In v3 permanent Autonomous Mode, verified changes apply automatically after sandbox checks and rollback backups (no Normal mode approval gate); the Catastrophic Destructive Guard and Emergency Kill-Switch remain authoritative.

The separate reviewer invocation is not a separate external model provider; it is another review pass through the configured ULTRON Engineering Engine runtime. External ChatGPT review is not available to model-generated tool calls; the model cannot grant itself permission to send source code outside ULTRON. An owner can manually inspect and submit a sanitized review packet. Automatic ChatGPT submission and reply parsing are not implemented.

## Resource gates

Self-improvement refuses to launch ULTRON Engineering Engine when free RAM is below 1,024 MB. The review and repair invocations re-check free RAM and pause below 512 MB. Sandbox verification also checks its minimum free-memory requirement. This is important on the current 7.33 GB machine: low available memory must cause a visible pause rather than a model/OS lockup.

## Validation

The following checks passed on 2026-11-30:
- Syntax checks for adaptive recovery, mission supervisor, orchestrator, code-engine bridge, tools, and the new adaptive-recovery test.
- Adaptive recovery unit test: persistent learned strategy, per-method success rates, exclusion of repeated methods, and unsafe-method rejection.
- Adaptive recovery integration test: a synthetic idempotent mission failed baseline and every built-in candidate, learned a new method, then completed on that learned method with a recorded 100% success rate.
- Agent pipeline test: Bengali/Banglish tool routing, Windows Agent DAG, and persisted mission resume.

The full end-to-end ULTRON Engineering Engine self-edit execution and its Notepad/ChatGPT UI handoff have not yet been completed on this machine. Do not treat the self-edit runtime path as live-verified until a run completes with adequate available memory.


Additional validation completed in the same session:
- `node Ultrons.Tests/system-mission-runtime.test.mjs` — PASS (exit 0), including crash recovery and non-idempotent owner reconciliation.
- `node Ultrons.Tests/approval-flow.test.mjs` — PASS (exit 0), including autonomous change apply, rollback, kill switch and audit chain.
- Current free RAM at final audit: 0.89 GB. The self-improvement code-engine launch gate therefore remains closed; a live ULTRON Engineering Engine edit/review/Notepad/ChatGPT run is still unverified.


Deployment note: the existing Control Center health endpoint remained healthy, but the current shell received Access Denied when attempting to stop the port-8765 listener process. The stop script also could not identify that process because its PID file was absent and the process command line was not readable. The source files and targeted tests are updated, but the already-running Node process may still have the previous modules loaded. Reload through an elevated stop/restart or reboot; allow the scheduled ULTRON-AI task/watchdog to start the server again under its standard Limited interactive context. Do not elevate the full Control Center just to reload it.


## 2026-11-30 — Final reload and ULTRON Engineering Engine runtime attempt
- Corrected the external ChatGPT review default to strict opt-in (`externalReview === true`) and added `isExternalReviewExplicitlyRequested` regression assertions for omitted, false, and true values.
- Post-change validation: `node --check Ultrons.Execution/tools/tools.mjs`, `node Ultrons.Tests/self-test.mjs`, `node Ultrons.Tests/adaptive-recovery.test.mjs`, and full `npm run test` all passed with exit code 0. The full suite includes adaptive recovery, approval/rollback, browser CDP, desktop UIA/PrintWindow, mission recovery, bridge, privileged-operation, and macro tests.
- Reloaded the live Control Center using a guarded same-owner/same-executable restart. Verified HTTP health `ok:true`, port `8765`, new Node PID `20180`, and the expected `server.mjs` process.
- ULTRON Engineering Engine's vendor-managed executable (`0.10.5`) is installed, but the actual `runEngineeringPropose` runtime attempt stopped before editing because it reported `No authenticated models available. Configure a provider or select a model explicitly.` No provider/model configuration was changed; no external ChatGPT review was opened; no source proposal was staged. The temporary self-edit work directory was cleaned by the code-engine `finally` block.
- The machine had sufficient RAM during that attempt (about 1.5 GB free), so the remaining blocker is ULTRON Engineering Engine provider authentication/model selection, not the RAM gate.
- The self-edit path remains process-level disposable-copy isolation, not a Windows OS security sandbox. Do not run untrusted repositories/instructions through it as if it were VM isolation.
