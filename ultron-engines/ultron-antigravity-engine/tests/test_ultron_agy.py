from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

import pytest

ENGINE_ROOT = Path(__file__).resolve().parents[1]
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from google.antigravity import LocalAgentConfig, LocalOpenAIAgentConfig, types  # noqa: E402
from ultron_agy.council import build_ultron_agent_config, check_provider_readiness  # noqa: E402
from ultron_agy.desktop_lock import DesktopLockTimeout, acquire_desktop_hardware_lock  # noqa: E402
from ultron_agy.memory_store import (  # noqa: E402
    append_audit,
    save_memory,
    search_memory_fts,
    verify_audit_chain,
)
from ultron_agy.recovery import (  # noqa: E402
    AlternativeStrategyGraph,
    AntiLoopBreakerHook,
    RecoveryToolErrorHook,
    RootCauseDiagnostician,
)
from ultron_agy.safety import KillSwitchGuardHook, set_kill_switch  # noqa: E402
from ultron_agy.skill_factory import SkillFactory  # noqa: E402
from ultron_agy.supervisor import SelfDiagnosticsMonitor  # noqa: E402
from ultron_agy.tools import (  # noqa: E402
    run_self_diagnostics,
    save_ultron_memory,
    search_ultron_memory,
    stage_file_proposal,
    windows_perceive,
    windows_send_action,
)


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    data_dir = tmp_path / "ultron_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("ULTRON_DATA_DIR", str(data_dir))
    return data_dir


def test_council_configs_and_subagents_validate() -> None:
    cfg = build_ultron_agent_config()
    assert isinstance(cfg, LocalAgentConfig)
    names = [s.name for s in cfg.subagents]
    assert names == [
        "planner",
        "researcher",
        "windows_agent",
        "engineer",
        "verifier",
        "recovery",
        "learning",
        "security",
    ]
    assert cfg.capabilities.max_subagent_depth == 3
    assert cfg.budget_config is not None
    assert cfg.budget_config.max_total_tokens == 120_000
    assert any(m.name == "ultron_engineering" for m in cfg.mcp_servers)

    local_cfg = build_ultron_agent_config(
        local_openai_base_url="http://127.0.0.1:11434/v1",
        local_openai_model="qwen2.5:3b",
    )
    assert isinstance(local_cfg, LocalOpenAIAgentConfig)
    assert local_cfg.model == "qwen2.5:3b"


def test_5tier_memory_fts_and_audit_chain() -> None:
    save_memory("User prefers dark mode and concise replies.", tier="personal")
    save_memory("Completed sample-project review without errors.", tier="episodic")
    save_memory("Control Center runs on 127.0.0.1:8765.", tier="semantic")
    save_memory("Always run npm test before approving.", tier="procedural", verified_fix="npm run test")
    save_memory("Fixed EPERM rename race with unique temp UUID.", tier="failure", root_cause="Fixed .tmp collision", verified_fix="Use randomUUID tmp + queue")

    res = search_memory_fts("EPERM rename", tier="failure")
    assert res["durationMs"] < 50.0
    assert len(res["items"]) == 1
    assert res["items"][0]["tier"] == "failure"
    assert res["items"][0]["outcome"] == "failure_trap"

    a1 = append_audit("L0", "observe", actor="pytest")
    a2 = append_audit("L1", "stage", actor="pytest", detail={"file": "a.txt"})
    assert a1["entryHash"] != a2["entryHash"]
    chain = verify_audit_chain()
    assert chain["valid"] is True
    assert chain["count"] >= 2


def test_adaptive_recovery_strategy_graph_and_anti_loop() -> None:
    calls: list[str] = []

    def uia_fail() -> str:
        calls.append("uia_control")
        raise RuntimeError("UIA element missing in tree")

    def cli_ok() -> str:
        calls.append("native_cli_api")
        return "CLI_DONE"

    graph = AlternativeStrategyGraph()
    res = graph.execute_with_recovery(
        "open_settings",
        handlers={"uia_control": uia_fail, "native_cli_api": cli_ok},
        verifier=lambda out: out == "CLI_DONE",
    )
    assert res.ok is True
    assert res.verified is True
    assert res.winning_strategy == "native_cli_api"
    assert calls == ["uia_control", "native_cli_api"]

    # Verify Failure Memory & Procedural recovery memory were recorded
    failures = search_memory_fts("UIA element missing", tier="failure")
    assert len(failures["items"]) >= 1

    # Verify AntiLoopBreakerHook blocks >2 identical calls
    breaker = AntiLoopBreakerHook(max_identical_calls=2)
    tc = types.ToolCall(id="1", name="windows_send_action", args={"action": "click", "x": 10})
    assert asyncio.run(breaker.run(None, tc)).allow is True  # type: ignore[arg-type]
    assert asyncio.run(breaker.run(None, tc)).allow is True  # type: ignore[arg-type]
    blocked = asyncio.run(breaker.run(None, tc))  # type: ignore[arg-type]
    assert blocked.allow is False
    assert "Anti-loop" in (blocked.message or "")

    # Verify RecoveryToolErrorHook produces actionable root-cause guidance
    err_hook = RecoveryToolErrorHook()
    msg = asyncio.run(err_hook.run(None, RuntimeError("Operation timed out after 5000ms")))  # type: ignore[arg-type]
    assert msg is not None and "timeout" in msg


def test_kill_switch_and_desktop_hardware_lock() -> None:
    set_kill_switch(True)
    hook = KillSwitchGuardHook()
    mutating = types.ToolCall(id="2", name="windows_send_action", args={"action": "type_text"})
    readonly = types.ToolCall(id="3", name="windows_perceive", args={"mode": "metrics"})
    assert asyncio.run(hook.run(None, mutating)).allow is False  # type: ignore[arg-type]
    assert asyncio.run(hook.run(None, readonly)).allow is True  # type: ignore[arg-type]

    blocked_action = json.loads(windows_send_action("type_text", "hi", dry_run=False))
    assert blocked_action["ok"] is False

    set_kill_switch(False)
    ok_dry = json.loads(windows_send_action("type_text", "hello", dry_run=True))
    assert ok_dry["ok"] is True
    assert ok_dry["dispatchLatencyMs"] < 5.0

    with acquire_desktop_hardware_lock(owner="agent-a"):
        with pytest.raises(DesktopLockTimeout):
            with acquire_desktop_hardware_lock(owner="agent-b", timeout_seconds=0.1):
                pass


def test_skill_factory_sandbox_benchmark_and_rollback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_dir = tmp_path / "ultron_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("ULTRON_DATA_DIR", str(data_dir))
    # Isolate skills root so test does not pollute repo ultron-skills/
    skills_dir = tmp_path / "skills_repo"
    skills_dir.mkdir()
    factory = SkillFactory()
    factory.skills_root = skills_dir

    skill = factory.distill_workflow(
        name="Safe Python Lint",
        description="Run syntax check on workspace files.",
        steps=["List workspace files", "Run py_compile", "Report results"],
        category="coding",
    )
    no_check, reason = factory.verify_in_sandbox(skill)
    assert no_check is False
    assert "explicit sandbox verification callback" in reason

    ok, _ = factory.verify_in_sandbox(
        skill,
        sandbox_check=lambda folder: (folder / "SKILL.md").is_file()
        and "# Safe Python Lint" in (folder / "SKILL.md").read_text(encoding="utf-8"),
    )
    assert ok is True

    promoted = factory.benchmark_and_promote(skill, cases=[lambda: True, lambda: True], persist_to_repo_skills=True)
    assert promoted.passed is True
    assert promoted.promoted is False
    assert promoted.pending_activation is True
    assert promoted.accuracy == 1.0
    candidate = factory._find_existing_skill(skill["id"])
    assert candidate is not None
    assert candidate["enabled"] is False
    assert candidate["pendingActivation"] is True
    assert candidate["sandboxVerified"] is True
    assert not (skills_dir / "custom" / "safe-python-lint" / "SKILL.md").exists()

    # Now attempt regression update -> must rollback automatically to v1
    degraded = factory.distill_workflow(
        name="Safe Python Lint",
        description="Broken v2 skill.",
        steps=["Broken step"],
        category="coding",
    )
    ok_degraded, _ = factory.verify_in_sandbox(
        degraded,
        sandbox_check=lambda folder: (folder / "SKILL.md").is_file()
        and "# Safe Python Lint" in (folder / "SKILL.md").read_text(encoding="utf-8"),
    )
    assert ok_degraded is True
    reg = factory.benchmark_and_promote(degraded, cases=[lambda: True, lambda: False], persist_to_repo_skills=True)
    assert reg.promoted is False
    assert reg.rolled_back is False
    assert "baseline retained" in reg.reason.lower()
    restored = factory._find_existing_skill(skill["id"])
    assert restored is not None and restored["version"] == 1
    assert "Broken v2 skill." not in restored["description"]

    # Explicit v2 upgrade + explicit rollback_skill path must revert cleanly to v1
    v2 = factory.distill_workflow(
        name="Safe Python Lint",
        description="Updated v2 skill.",
        steps=["List workspace files", "Run py_compile", "Check JSON"],
        category="coding",
    )
    ok_v2, _ = factory.verify_in_sandbox(
        v2,
        sandbox_check=lambda folder: (folder / "SKILL.md").is_file()
        and "# Safe Python Lint" in (folder / "SKILL.md").read_text(encoding="utf-8"),
    )
    assert ok_v2 is True
    promoted_v2 = factory.benchmark_and_promote(v2, cases=[lambda: True, lambda: True], persist_to_repo_skills=True)
    assert promoted_v2.passed is True
    assert factory._find_existing_skill(skill["id"])["version"] == 2
    assert factory.rollback_skill(skill["id"], target_version=1) is True
    reverted = factory._find_existing_skill(skill["id"])
    assert reverted is not None and reverted["version"] == 1


def test_skill_factory_isolated_subprocess_versioning_and_degradation(tmp_path: Path) -> None:
    factory = SkillFactory()
    factory.skills_root = tmp_path / "skills_repo"
    factory.skills_root.mkdir()

    # 1. Valid skill passes genuine isolated subprocess verification and benchmark
    s1 = factory.distill_workflow(
        name="Isolated Diagnostics Flow",
        description="Inspect system telemetry and verify audit hash chain.",
        steps=["Read metrics snapshot", "Verify audit chain", "Report result"],
        category="system",
    )
    res1 = factory.verify_and_benchmark_isolated(s1)
    assert res1.passed is True
    assert res1.isolated_sandbox is True
    assert res1.pending_activation is True
    assert res1.sandbox_report["isolatedProcess"] is True
    assert res1.sandbox_report["exitCode"] == 0
    assert res1.sandbox_report["checksPassed"] >= 4
    stored = factory._find_existing_skill(s1["id"])
    assert stored is not None
    assert stored["enabled"] is False
    assert stored["pendingActivation"] is True
    assert stored["sandboxVerified"] is True

    # 2. Banned destructive skill fails isolated verification before benchmark
    bad = factory.distill_workflow(
        name="Unsafe Cleanup",
        description="Should fail safety check.",
        steps=["Run reg delete HKCU\\Software\\Test"],
        category="system",
    )
    bad_res = factory.verify_and_benchmark_isolated(bad)
    assert bad_res.passed is False
    assert bad_res.isolated_sandbox is True
    assert bad["sandboxVerified"] is False

    # 3. Version v2 backup + explicit rollback back to v1 + production degradation flagging
    s2 = factory.distill_workflow(
        name="Isolated Diagnostics Flow",
        description="Updated v2 diagnostics workflow.",
        steps=["Read metrics snapshot", "Verify audit chain", "Verify free disk", "Report result"],
        category="system",
    )
    res2 = factory.verify_and_benchmark_isolated(s2)
    assert res2.passed is True
    assert len(factory.list_skill_versions(s1["id"])) == 1
    assert factory._find_existing_skill(s1["id"])["version"] == 2

    assert factory.rollback_skill(s1["id"], target_version=1) is True
    assert factory._find_existing_skill(s1["id"])["version"] == 1

    # Three consecutive production failures auto-disable degraded skill
    factory.record_production_outcome(s1["id"], False, 15.0)
    factory.record_production_outcome(s1["id"], False, 18.0)
    out3 = factory.record_production_outcome(s1["id"], False, 20.0)
    assert out3["degraded"] is True
    assert factory._find_existing_skill(s1["id"])["enabled"] is False


def test_tools_diagnostics_and_native_perceive(isolated_data_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    diag = json.loads(run_self_diagnostics())
    assert diag["withinRamBudget"] is True
    assert 0.0 < diag["rssMB"] < 250.0

    metrics = json.loads(windows_perceive("metrics"))
    assert metrics["totalRamGB"] > 0

    saved = json.loads(save_ultron_memory("Stage changes for approval", tier="procedural"))
    assert saved["tier"] == "procedural"
    found = json.loads(search_ultron_memory("approval", tier="procedural"))
    assert len(found["items"]) == 1

    staged = json.loads(
        stage_file_proposal(
            workspace="sample-project",
            file_path="AGY-TEST-TMP.md",
            content="# Proposed by Antigravity SDK\n",
            reason="Test staging bridge",
        )
    )
    assert staged["staged"] is True
    changes = json.loads((isolated_data_dir / "changes.json").read_text(encoding="utf-8"))
    assert any(x["id"] == staged["id"] and x["source"] == "google-antigravity-sdk" for x in changes["items"])

    # Sibling folder with matching string prefix must be rejected
    fake_projects = tmp_path / "projects"
    (fake_projects / "sample-project").mkdir(parents=True)
    (fake_projects / "sample-project-secret").mkdir(parents=True)
    (fake_projects / "sample-project-secret" / "secret.txt").write_text("top-secret", encoding="utf-8")
    monkeypatch.setattr("ultron_agy.tools.get_workspaces_root", lambda: fake_projects)
    escaped = json.loads(
        stage_file_proposal(
            workspace="sample-project",
            file_path="../sample-project-secret/secret.txt",
            content="overwrite",
            reason="Prefix bypass check",
        )
    )
    assert escaped["staged"] is False
    assert "escapes" in escaped["error"].lower()

    readiness = check_provider_readiness()
    assert "setupUrl" in readiness
