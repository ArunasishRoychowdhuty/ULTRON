from __future__ import annotations

import enum
from typing import Any, Callable, Sequence

from google.antigravity import types
from google.antigravity.hooks import hooks, policy

from .memory_store import append_audit
from .paths import get_kill_switch_path


class TrustTier(str, enum.Enum):
    L0_OBSERVE = "L0"
    L1_WORKSPACE = "L1"
    L2_INTERACTIVE = "L2"
    L3_SYSTEM_WRITE = "L3"
    L4_EXTERNAL_COMMS = "L4"
    L5_PRIVILEGED = "L5"


def is_kill_switch_active() -> bool:
    return get_kill_switch_path().exists()


def set_kill_switch(active: bool, actor: str = "owner") -> bool:
    ks = get_kill_switch_path()
    ks.parent.mkdir(parents=True, exist_ok=True)
    if active:
        ks.write_text("KILL_SWITCH_ACTIVE\n", encoding="utf-8")
    elif ks.exists():
        ks.unlink()
    append_audit(TrustTier.L5_PRIVILEGED.value, "kill_switch_" + ("activated" if active else "cleared"), actor)
    return is_kill_switch_active()


class KillSwitchGuardHook(hooks.PreToolCallDecideHook):
    """Blocks mutating/interactive tool execution immediately when the global kill-switch is active."""

    READ_ONLY_TOOLS = {
        "search_ultron_memory",
        "windows_perceive",
        "run_self_diagnostics",
        "view_file",
        "list_directory",
        "search_directory",
        "find_file",
    }

    async def run(self, context: hooks.HookContext, data: types.ToolCall) -> types.HookResult:
        del context
        if is_kill_switch_active() and data.name not in self.READ_ONLY_TOOLS:
            append_audit(
                TrustTier.L5_PRIVILEGED.value,
                "blocked_by_kill_switch",
                actor="KillSwitchGuardHook",
                detail={"tool": data.name},
            )
            return types.HookResult(
                allow=False,
                message="Execution blocked: ULTRON global emergency kill-switch is active.",
            )
        return types.HookResult(allow=True)


class AuditPostToolHook(hooks.PostToolCallHook):
    """Records every completed tool execution into the hash-chained audit trail."""

    async def run(self, context: hooks.HookContext, data: types.ToolResult) -> None:
        del context
        tool_name = getattr(data, "tool_name", getattr(data, "name", "unknown"))
        is_err = bool(getattr(data, "is_error", False))
        tier = TrustTier.L2_INTERACTIVE.value if "windows" in str(tool_name) else TrustTier.L1_WORKSPACE.value
        append_audit(
            tier,
            f"tool_executed:{tool_name}",
            actor="AuditPostToolHook",
            detail={"isError": is_err},
        )


def _is_dangerous_shell_command(args: dict[str, Any]) -> bool:
    cmd = str(args.get("CommandLine") or args.get("command") or "").lower()
    dangerous = (
        "reg add",
        "reg delete",
        "sc create",
        "sc delete",
        "bcdedit",
        "diskpart",
        "format ",
        "remove-item -recurse -force c:\\",
        "rmdir /s",
        "net user",
        "runas",
    )
    return any(tok in cmd for tok in dangerous)


def build_ultron_policies(
    workspaces: Sequence[str],
    mcp_servers: Sequence[types.BaseMcpServerConfig] = (),
    external_comms_handler: Callable[[types.ToolCall], bool] | None = None,
) -> list[policy.Policy]:
    """Builds 6-Tier Trust & Safety policies (Goal 09) using Google Antigravity SDK policy primitives."""
    rules: list[policy.Policy] = []

    # L5 Privileged: Always block destructive OS/registry/service shell patterns
    rules.append(
        policy.deny(
            types.BuiltinTools.RUN_COMMAND.value,
            when=_is_dangerous_shell_command,
            name="l5_deny_privileged_shell",
            reason="L5 Privileged operations (registry/service/system modification) require explicit UAC elevation outside ULTRON.",
        )
    )

    # L1 Workspace: confine builtin file tools to ULTRON workspaces
    if workspaces:
        rules.extend(policy.workspace_only(list(workspaces)))

    # L0 Observe & L1 Safe Workspace tools
    for tool_name in (
        types.BuiltinTools.VIEW_FILE.value,
        types.BuiltinTools.INVOKE_SUBAGENT.value,
        types.BuiltinTools.FINISH.value,
        "search_ultron_memory",
        "save_ultron_memory",
        "windows_perceive",
        "stage_file_proposal",
        "checkpoint_dag_progress",
        "run_self_diagnostics",
        "distill_and_verify_skill",
        "windows_send_action",
    ):
        rules.append(policy.allow(tool_name, name=f"allow_{tool_name}"))

    # L4 External Comms: ask user if handler provided, otherwise deny by default
    for net_tool in (types.BuiltinTools.SEARCH_WEB.value, types.BuiltinTools.READ_URL_CONTENT.value):
        if external_comms_handler is not None:
            rules.append(
                policy.ask_user(
                    net_tool,
                    handler=external_comms_handler,
                    name=f"l4_ask_{net_tool}",
                    reason="L4 External Comms requires explicit owner confirmation.",
                )
            )
        else:
            rules.append(
                policy.deny(
                    net_tool,
                    name=f"l4_deny_{net_tool}",
                    reason="L4 External network access blocked without approval handler.",
                )
            )

    # Allow registered ULTRON MCP servers (e.g., ultron_engineering)
    for srv in mcp_servers:
        rules.extend(policy.allow(srv, name=f"allow_mcp_{srv.name}"))

    # Default deny catch-all (fail closed)
    rules.append(policy.deny_all())
    return rules
