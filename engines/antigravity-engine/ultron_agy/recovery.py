from __future__ import annotations

import hashlib
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from google.antigravity import types
from google.antigravity.hooks import hooks

from .memory_store import get_ranked_strategies, record_strategy_outcome, save_memory

STRATEGY_GRAPH = [
    "uia_control",      # Strategy A: UI Automation (Direct control)
    "native_cli_api",   # Strategy B: Native App API / CLI Command
    "keyboard_shortcut",# Strategy C: Keyboard Shortcut / Navigation
    "vision_mouse",     # Strategy D: Vision-Guided Mouse Injection
]


@dataclass
class ErrorDiagnosis:
    error_class: str
    root_cause: str
    strategies: list[str]


class RootCauseDiagnostician:
    """Immediately diagnoses execution failures into structured error classes & fallback strategies."""

    PATTERNS: list[tuple[str, str, list[str]]] = [
        (r"timeout|timed out|deadline", "timeout", ["native_cli_api", "keyboard_shortcut", "uia_control", "vision_mouse"]),
        (r"not found|missing|no element|uia element", "missing_element", ["keyboard_shortcut", "vision_mouse", "native_cli_api", "uia_control"]),
        (r"permission|denied|uipi|access|kill-switch|403|blocked", "permission_denied", ["native_cli_api", "keyboard_shortcut"]),
        (r"focus|foreground|inactive", "ui_focus_lost", ["uia_control", "keyboard_shortcut", "vision_mouse"]),
        (r"loop|repeated", "loop_detected", ["native_cli_api", "vision_mouse"]),
        (r"escape|traversal|symlink|invalid path", "invalid_path", ["native_cli_api"]),
    ]

    @classmethod
    def classify(cls, error_text: str) -> ErrorDiagnosis:
        lower = str(error_text or "").lower()
        for pattern, err_cls, default_order in cls.PATTERNS:
            if re.search(pattern, lower):
                ranked = get_ranked_strategies(err_cls)
                if ranked:
                    learned_ids = [r["strategy_id"] for r in ranked if r["strategy_id"] in default_order]
                    remainder = [s for s in default_order if s not in learned_ids]
                    return ErrorDiagnosis(err_cls, str(error_text)[:300], learned_ids + remainder)
                return ErrorDiagnosis(err_cls, str(error_text)[:300], list(default_order))
        return ErrorDiagnosis("unknown", str(error_text)[:300], list(STRATEGY_GRAPH))


@dataclass
class RecoveryRunResult:
    ok: bool
    winning_strategy: str | None = None
    attempts: list[dict[str, Any]] = field(default_factory=list)
    verified: bool = False
    output: Any = None
    error: str = ""


class AlternativeStrategyGraph:
    """Multi-path autonomous problem solver governed by 'Never Repeat The Same Mistake'."""

    def __init__(self, max_attempts: int = 4) -> None:
        self.max_attempts = max_attempts

    def execute_with_recovery(
        self,
        action_name: str,
        handlers: dict[str, Callable[[], Any]],
        verifier: Callable[[Any], bool] | None = None,
        initial_order: list[str] | None = None,
    ) -> RecoveryRunResult:
        order = list(initial_order or STRATEGY_GRAPH)
        tried: set[str] = set()
        attempts: list[dict[str, Any]] = []
        idx = 0

        while idx < len(order) and len(attempts) < self.max_attempts:
            strategy_id = order[idx]
            idx += 1
            if strategy_id in tried or strategy_id not in handlers:
                continue
            tried.add(strategy_id)

            t0 = time.perf_counter()
            try:
                out = handlers[strategy_id]()
                dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                verified = True if verifier is None else bool(verifier(out))
                if not verified:
                    raise RuntimeError(f"Post-execution verification failed after strategy '{strategy_id}'")

                record_strategy_outcome(action_name, strategy_id, True, dt_ms)
                attempts.append({"strategy": strategy_id, "ok": True, "latencyMs": dt_ms, "verified": True})
                if len(attempts) > 1:
                    save_memory(
                        f"Recovered '{action_name}' using fallback strategy '{strategy_id}' after earlier failure.",
                        tier="procedural",
                        verified_fix=f"Use {strategy_id} for {action_name}",
                        tags=["recovery", action_name, strategy_id],
                        source="recovery-engine",
                    )
                return RecoveryRunResult(
                    ok=True,
                    winning_strategy=strategy_id,
                    attempts=attempts,
                    verified=True,
                    output=out,
                )
            except Exception as exc:
                dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                diag = RootCauseDiagnostician.classify(str(exc))
                record_strategy_outcome(diag.error_class, strategy_id, False, dt_ms, str(exc))
                record_strategy_outcome(action_name, strategy_id, False, dt_ms, str(exc))
                save_memory(
                    f"Strategy '{strategy_id}' failed on '{action_name}': {exc}",
                    tier="failure",
                    root_cause=f"[{diag.error_class}] {diag.root_cause}",
                    tags=["failure", action_name, strategy_id, diag.error_class],
                    source="recovery-engine",
                )
                attempts.append(
                    {
                        "strategy": strategy_id,
                        "ok": False,
                        "latencyMs": dt_ms,
                        "errorClass": diag.error_class,
                        "error": str(exc),
                    }
                )
                # Dynamically adapt remaining order based on root-cause diagnosis
                adapted = [s for s in diag.strategies if s not in tried and s in handlers]
                for rem in order[idx:]:
                    if rem not in tried and rem not in adapted and rem in handlers:
                        adapted.append(rem)
                order = adapted
                idx = 0

        last_err = attempts[-1]["error"] if attempts else "No applicable strategy handler available."
        return RecoveryRunResult(ok=False, attempts=attempts, verified=False, error=last_err)


class AntiLoopBreakerHook(hooks.PreToolCallDecideHook):
    """Prevents repeated identical tool calls within a session ('Never Repeat The Same Mistake')."""

    def __init__(self, max_identical_calls: int = 2) -> None:
        self.max_identical_calls = max_identical_calls
        self._seen_counts: dict[str, int] = {}

    @staticmethod
    def _fingerprint(tool_call: types.ToolCall) -> str:
        raw = json.dumps({"tool": tool_call.name, "args": tool_call.args or {}}, sort_keys=True, default=str)
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    async def run(self, context: hooks.HookContext, data: types.ToolCall) -> types.HookResult:
        del context
        fp = self._fingerprint(data)
        count = self._seen_counts.get(fp, 0) + 1
        self._seen_counts[fp] = count
        if count > self.max_identical_calls:
            return types.HookResult(
                allow=False,
                message=(
                    f"Anti-loop circuit breaker triggered: identical call to '{data.name}' "
                    f"attempted {count} times. Switch to an alternate strategy in the Strategy Graph."
                ),
            )
        return types.HookResult(allow=True)


class RecoveryToolErrorHook(hooks.OnToolErrorHook):
    """Intercepts tool execution exceptions, logs Failure Memory, and guides the agent to recover."""

    async def run(self, context: hooks.HookContext, data: Exception) -> str | None:
        del context
        diag = RootCauseDiagnostician.classify(str(data))
        save_memory(
            f"SDK tool failure [{diag.error_class}]: {data}",
            tier="failure",
            root_cause=diag.root_cause,
            tags=["failure", "sdk-hook", diag.error_class],
            source="RecoveryToolErrorHook",
        )
        alt = ", ".join(diag.strategies[:3])
        return (
            f"[ULTRON Root-Cause Diagnostician: {diag.error_class}] {diag.root_cause}. "
            f"Do NOT repeat the exact same call. Try an alternate strategy in order: {alt}."
        )
