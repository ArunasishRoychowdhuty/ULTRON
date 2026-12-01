from __future__ import annotations

import argparse
import asyncio
import json
import sys

from .council import build_council_subagents, build_ultron_agent_config, check_provider_readiness, run_antigravity_prompt
from .memory_store import search_memory_fts, verify_audit_chain
from .paths import get_win_agent_exe
from .skill_factory import SkillFactory
from .supervisor import SelfDiagnosticsMonitor


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="ultron-agy", description="ULTRON Google Antigravity SDK Engine")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("doctor", help="Check SDK, council config, native agent, and provider readiness")
    sub.add_parser("diagnostics", help="Run Goal 08 self-diagnostics snapshot")

    mem_p = sub.add_parser("memory-search", help="Search 5-tier SQLite FTS5 memory")
    mem_p.add_argument("query")
    mem_p.add_argument("--tier", default="")

    chat_p = sub.add_parser("chat", help="Run a prompt through the Google Antigravity SDK council")
    chat_p.add_argument("prompt")
    chat_p.add_argument("--model", default=None)
    chat_p.add_argument("--local-base", default=None)
    chat_p.add_argument("--local-model", default=None)
    chat_p.add_argument("--conversation-id", default=None)

    sv_p = sub.add_parser("skill-verify", help="Verify and benchmark a skill in an isolated subprocess")
    sv_p.add_argument("--id", default="")
    sv_p.add_argument("--name", default="")
    sv_p.add_argument("--description", default="")
    sv_p.add_argument("--instructions", default="")
    sv_p.add_argument("--category", default="custom")

    sr_p = sub.add_parser("skill-rollback", help="Roll back a skill to its previous version backup")
    sr_p.add_argument("--id", required=True)
    sr_p.add_argument("--version", type=int, default=None)

    sl_p = sub.add_parser("skill-versions", help="List saved backup versions for a skill")
    sl_p.add_argument("--id", required=True)

    args = parser.parse_args(argv)

    if args.cmd == "doctor":
        cfg = build_ultron_agent_config()
        declared_subagents = build_council_subagents()
        runtime_subagents = list(getattr(cfg, "subagents", []) or [])
        caps = getattr(cfg, "capabilities", None)
        enable_subagents = bool(getattr(caps, "enable_subagents", False)) if caps is not None else False
        provider_readiness = check_provider_readiness()
        native_ok = get_win_agent_exe().exists()
        audit_chain = verify_audit_chain()
        payload = {
            # Structural health and live operational readiness are reported separately.
            "ok": bool(native_ok and audit_chain.get("valid", False)),
            "sdk": "google-antigravity",
            "configType": type(cfg).__name__,
            "subagents": [s.name for s in declared_subagents],
            "councilConfiguredCount": len(declared_subagents),
            "councilRoles": [
                {"name": s.name, "description": s.description}
                for s in declared_subagents
            ],
            "runtimeSubagents": [s.name for s in runtime_subagents] if enable_subagents else [],
            "runtimeSubagentsEnabled": bool(runtime_subagents and enable_subagents),
            "customTools": [getattr(t, "__name__", str(t)) for t in getattr(cfg, "tools", [])],
            "mcpServers": [m.name for m in getattr(cfg, "mcp_servers", [])],
            "winNativeAgentExists": native_ok,
            "auditChain": audit_chain,
            "providerReadiness": provider_readiness,
            "operationalReady": bool(provider_readiness.get("ready", False)),
        }
        print(json.dumps(payload, indent=2))
        return 0 if res.passed else 1

    if args.cmd == "diagnostics":
        print(json.dumps(SelfDiagnosticsMonitor.capture_health(), indent=2))
        return 0

    if args.cmd == "memory-search":
        print(json.dumps(search_memory_fts(args.query, tier=args.tier or None), indent=2))
        return 0

    if args.cmd == "chat":
        res = asyncio.run(
            run_antigravity_prompt(
                args.prompt,
                model=args.model,
                local_openai_base_url=args.local_base,
                local_openai_model=args.local_model,
                conversation_id=args.conversation_id,
            )
        )
        print(json.dumps(res, indent=2))
        return 0 if res.get("ok") else 1

    if args.cmd == "skill-verify":
        factory = SkillFactory()
        existing = factory._find_existing_skill(args.id) if args.id else None
        if existing is not None:
            candidate = dict(existing)
        else:
            steps = [ln.strip() for ln in str(args.instructions or "").splitlines() if ln.strip()]
            candidate = factory.distill_workflow(
                name=args.name or (args.id or "Custom Skill"),
                description=args.description or "Distilled ULTRON workflow",
                steps=steps or ["Verify inputs and preconditions"],
                category=args.category or "custom",
            )
            if args.id:
                candidate["id"] = args.id
        res = factory.verify_and_benchmark_isolated(candidate)
        payload = {
            "ok": bool(res.passed),
            "skillId": res.skill_id,
            "passed": res.passed,
            "accuracy": res.accuracy,
            "avgLatencyMs": res.avg_latency_ms,
            "previousScore": res.previous_score,
            "score": res.score,
            "pendingActivation": res.pending_activation,
            "rolledBack": res.rolled_back,
            "isolatedSandbox": res.isolated_sandbox,
            "sandboxReport": res.sandbox_report,
            "reason": res.reason,
        }
        print(json.dumps(payload, indent=2))
        return 0 if res.passed else 1

    if args.cmd == "skill-rollback":
        factory = SkillFactory()
        ok = factory.rollback_skill(args.id, target_version=args.version)
        restored = factory._find_existing_skill(args.id) if ok else None
        print(json.dumps({"ok": bool(ok), "skillId": args.id, "skill": restored}, indent=2))
        return 0 if ok else 1

    if args.cmd == "skill-versions":
        factory = SkillFactory()
        versions = factory.list_skill_versions(args.id)
        print(json.dumps({"ok": True, "skillId": args.id, "versions": versions}, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
