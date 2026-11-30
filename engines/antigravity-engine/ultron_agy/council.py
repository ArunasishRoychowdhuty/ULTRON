from __future__ import annotations

import json
import os
import shutil
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

from google.antigravity import Agent, LocalAgentConfig, LocalOpenAIAgentConfig, types

from .paths import (
    get_agy_sessions_dir,
    get_app_root,
    get_data_root,
    get_mcp_bridge_path,
    get_skills_root,
    get_workspaces_root,
)
from .recovery import AntiLoopBreakerHook, RecoveryToolErrorHook
from .safety import AuditPostToolHook, KillSwitchGuardHook, build_ultron_policies
from .tools import (
    run_self_diagnostics,
    save_ultron_memory,
    search_ultron_memory,
    stage_file_proposal,
    windows_perceive,
    windows_send_action,
)

LOCAL_DISCOVERY_PORTS = (11434, 1234, 8080)


def normalize_local_openai_base(base_url: str) -> str:
    """Normalizes an OpenAI-compatible local server URL to end with /v1."""
    raw = str(base_url or "").strip()
    if not raw:
        raise ValueError("Local OpenAI base URL is empty.")
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Invalid local OpenAI base URL: {raw}")
    clean_path = parsed.path.rstrip("/")
    if clean_path.endswith("/chat/completions"):
        clean_path = clean_path[: -len("/chat/completions")]
    if not clean_path:
        clean_path = "/v1"
    elif not clean_path.endswith("/v1"):
        clean_path = clean_path + "/v1"
    return urllib.parse.urlunparse((parsed.scheme, parsed.netloc, clean_path, "", "", ""))


def load_control_center_providers() -> dict[str, Any]:
    """Reads Control Center provider configuration from %LOCALAPPDATA%/ULTRON/providers.json."""
    providers_path = get_data_root() / "providers.json"
    if not providers_path.is_file():
        return {}
    try:
        data = json.loads(providers_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def resolve_control_center_local_config() -> dict[str, str]:
    """Resolves local OpenAI config from Control Center providers.json, falling back to env vars."""
    cfg = load_control_center_providers()
    mode = str(cfg.get("mode") or "hybrid").strip().lower()
    if mode not in ("hybrid", "cloud", "local"):
        mode = "hybrid"

    local_cfg = cfg.get("local") if isinstance(cfg.get("local"), dict) else {}
    cc_base = str(local_cfg.get("apiBase") or "").strip()
    cc_model = str(local_cfg.get("model") or "").strip()

    if mode != "cloud" and cc_base and cc_model:
        try:
            return {
                "mode": mode,
                "apiBase": normalize_local_openai_base(cc_base),
                "model": cc_model,
                "source": "control-center",
            }
        except ValueError:
            pass

    env_base = os.environ.get("ULTRON_LOCAL_API_BASE", "").strip()
    env_model = os.environ.get("ULTRON_LOCAL_MODEL", "").strip()
    if env_base and env_model:
        try:
            return {
                "mode": mode,
                "apiBase": normalize_local_openai_base(env_base),
                "model": env_model,
                "source": "env",
            }
        except ValueError:
            pass

    return {"mode": mode, "apiBase": "", "model": "", "source": "none"}


def _extract_models(payload: Any) -> list[str]:
    if not isinstance(payload, dict):
        return []
    if isinstance(payload.get("data"), list):
        return [str(m.get("id") or m.get("name") or "") for m in payload["data"] if isinstance(m, dict) and (m.get("id") or m.get("name"))]
    if isinstance(payload.get("models"), list):
        return [str(m.get("name") or m.get("model") or m.get("id") or "") for m in payload["models"] if isinstance(m, dict) and (m.get("name") or m.get("model") or m.get("id"))]
    return []


def _match_model(models: list[str], model: str) -> bool | None:
    if not model or not models:
        return None
    target = model.strip()
    return any(m == target or m.startswith(target + ":") or m.split("/")[-1] == target for m in models)


def probe_local_openai_endpoint(base_url: str, model: str = "", timeout: float = 1.5) -> dict[str, Any]:
    """Probes an OpenAI-compatible local endpoint (/v1/models, /health, /api/tags)."""
    try:
        norm_base = normalize_local_openai_base(base_url)
    except ValueError as exc:
        return {"ok": False, "reachable": False, "apiBase": str(base_url or ""), "models": [], "modelFound": None, "error": str(exc)}

    models_url = f"{norm_base}/models"
    try:
        req = urllib.request.Request(models_url, headers={"Accept": "application/json"}, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                payload = json.loads(raw) if raw.strip() else None
            except json.JSONDecodeError:
                payload = None
            if not isinstance(payload, dict) or (
                not isinstance(payload.get("data"), list) and not isinstance(payload.get("models"), list)
            ):
                return {
                    "ok": False,
                    "reachable": True,
                    "apiBase": norm_base,
                    "models": [],
                    "modelFound": None,
                    "error": "Invalid JSON /v1/models response",
                }
            models = _extract_models(payload)
            return {
                "ok": True,
                "reachable": True,
                "apiBase": norm_base,
                "models": models,
                "modelFound": _match_model(models, model),
                "error": "",
            }
    except urllib.error.HTTPError as exc:
        parsed = urllib.parse.urlparse(norm_base)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if exc.code in (404, 405):
            for suffix in ("/health", "/api/tags"):
                try:
                    req2 = urllib.request.Request(origin + suffix, headers={"Accept": "application/json"}, method="GET")
                    with urllib.request.urlopen(req2, timeout=min(timeout, 0.8)) as resp2:
                        raw2 = resp2.read().decode("utf-8", errors="replace")
                        try:
                            payload2 = json.loads(raw2) if raw2.strip() else None
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(payload2, dict):
                            continue
                        if suffix == "/api/tags" and not isinstance(payload2.get("models"), list):
                            continue
                        if suffix == "/health" and not any(k in payload2 for k in ("status", "ok", "models_loaded")):
                            continue
                        models = _extract_models(payload2)
                        return {
                            "ok": True,
                            "reachable": True,
                            "apiBase": norm_base,
                            "models": models,
                            "modelFound": _match_model(models, model),
                            "error": "",
                        }
                except Exception:
                    continue
        return {"ok": False, "reachable": True, "apiBase": norm_base, "models": [], "modelFound": None, "error": f"HTTP {exc.code}"}
    except Exception as exc:
        return {"ok": False, "reachable": False, "apiBase": norm_base, "models": [], "modelFound": None, "error": str(exc)}


def discover_local_openai_endpoint(ports: tuple[int, ...] = LOCAL_DISCOVERY_PORTS, timeout: float = 0.6) -> dict[str, Any]:
    """Auto-discovers a running local OpenAI-compatible server on ports 11434, 1234, or 8080."""
    for port in ports:
        probe = probe_local_openai_endpoint(f"http://127.0.0.1:{port}/v1", timeout=timeout)
        if probe["ok"]:
            return {"found": True, "port": port, **probe}
    return {"found": False, "apiBase": "", "port": 0, "models": [], "error": f"No local server found on ports {ports}"}


def _should_use_local(
    *,
    model: str | None,
    local_openai_base_url: str | None,
    local_openai_model: str | None,
) -> tuple[str | None, str | None, str]:
    if local_openai_base_url and local_openai_model:
        return normalize_local_openai_base(local_openai_base_url), local_openai_model, "explicit"
    if model:
        return None, None, "explicit-gemini"

    has_gemini_key = bool(os.environ.get("GEMINI_API_KEY"))
    use_vertex = os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("1", "true")
    has_gemini = has_gemini_key or use_vertex

    local_cfg = resolve_control_center_local_config()
    if local_cfg["apiBase"] and local_cfg["model"]:
        if local_cfg["mode"] == "local" or not has_gemini:
            return local_cfg["apiBase"], local_cfg["model"], local_cfg["source"]
    return None, None, "gemini"


def check_provider_readiness() -> dict[str, Any]:
    """Checks hosted Gemini / Vertex / Control Center Local OpenAI readiness without inventing credentials."""
    has_gemini_key = bool(os.environ.get("GEMINI_API_KEY"))
    use_vertex = os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("1", "true")
    local_cfg = resolve_control_center_local_config()
    local_configured = bool(local_cfg["apiBase"] and local_cfg["model"])
    local_probe = (
        probe_local_openai_endpoint(local_cfg["apiBase"], local_cfg["model"], timeout=0.5)
        if local_configured
        else {"reachable": False, "models": []}
    )
    local_reachable = bool(local_probe.get("reachable", False)) and bool(local_probe.get("ok", False))
    mode = local_cfg["mode"]
    if mode == "local":
        ready = local_configured and local_reachable
    elif mode == "cloud":
        ready = has_gemini_key or use_vertex
    else:
        ready = has_gemini_key or use_vertex or (local_configured and local_reachable)
    return {
        "ready": ready,
        "geminiApiKeySet": has_gemini_key,
        "vertexEnabled": use_vertex,
        "localOpenAIConfigured": local_configured,
        "providerMode": local_cfg["mode"],
        "localApiBase": local_cfg["apiBase"],
        "localModel": local_cfg["model"],
        "localSource": local_cfg["source"],
        "localReachable": local_reachable,
        "localModels": local_probe.get("models", []),
        "setupUrl": "https://aistudio.google.com/app/api-keys" if not ready else "",
    }


def build_council_subagents() -> list[types.SubagentConfig]:
    """Goal 06: Specialized 8-member Multi-Agent Council using Google Antigravity SDK SubagentConfig."""
    return [
        types.SubagentConfig(
            name="planner",
            description="Decomposes user objectives into dependency-ordered execution DAGs and acceptance checks.",
            system_instructions="You are ULTRON Planner. Decompose tasks cleanly and check memory before planning.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.VIEW_FILE, types.BuiltinTools.FINISH],
            ),
            tools=[search_ultron_memory],
        ),
        types.SubagentConfig(
            name="researcher",
            description="Investigates codebases, memory, and evidence while separating verified facts from assumptions.",
            system_instructions="You are ULTRON Researcher. Never claim external facts without tool evidence.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.VIEW_FILE, types.BuiltinTools.FINISH],
            ),
            tools=[search_ultron_memory],
        ),
        types.SubagentConfig(
            name="windows_agent",
            description="Perceives and interacts with the Windows 11 desktop via native C++20 UIA, DXGI, and SendInput under the global hardware lock.",
            system_instructions="You are ULTRON Windows Agent. Prefer UIA / native APIs before mouse injection and respect the kill-switch.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.FINISH],
            ),
            tools=[windows_perceive, windows_send_action],
        ),
        types.SubagentConfig(
            name="engineer",
            description="Writes code and stages complete file replacement proposals for Control Center owner approval.",
            system_instructions="You are ULTRON Engineer. Stage file changes with stage_file_proposal; never bypass approval gates.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.VIEW_FILE, types.BuiltinTools.FINISH],
            ),
            tools=[search_ultron_memory, stage_file_proposal],
        ),
        types.SubagentConfig(
            name="verifier",
            description="Independently verifies outputs, file existence, hashes, and test results after actions.",
            system_instructions="You are ULTRON Verifier. Verify post-execution state independently.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.VIEW_FILE, types.BuiltinTools.FINISH],
            ),
            tools=[windows_perceive, run_self_diagnostics],
        ),
        types.SubagentConfig(
            name="recovery",
            description="Diagnoses failures and switches immediately to alternate strategies without repeating mistakes.",
            system_instructions="You are ULTRON Recovery Agent. Classify root causes and record failure lessons.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.FINISH],
            ),
            tools=[search_ultron_memory, save_ultron_memory, windows_perceive],
        ),
        types.SubagentConfig(
            name="learning",
            description="Distills successful workflows into procedural skills and episodic memory lessons.",
            system_instructions="You are ULTRON Learning Agent. Capture reusable workflows and user corrections.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.FINISH],
            ),
            tools=[search_ultron_memory, save_ultron_memory],
        ),
        types.SubagentConfig(
            name="security",
            description="Audits tool plans, prompt inputs, workspace boundaries, and L0-L5 trust-tier compliance.",
            system_instructions="You are ULTRON Security Auditor. Enforce least privilege, path safety, and kill-switch policies.",
            capabilities=types.SubagentCapabilities(
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                enabled_tools=[types.BuiltinTools.VIEW_FILE, types.BuiltinTools.FINISH],
            ),
            tools=[run_self_diagnostics],
        ),
    ]


def build_ultron_agent_config(
    *,
    model: str | None = None,
    local_openai_base_url: str | None = None,
    local_openai_model: str | None = None,
    conversation_id: str | None = None,
    max_total_tokens: int = 120_000,
    include_mcp: bool = True,
    activate_subagents: bool | None = None,
) -> LocalAgentConfig | LocalOpenAIAgentConfig:
    """Builds the Google Antigravity SDK configuration for ULTRON Supreme Orchestrator & Multi-Agent Council."""
    workspaces = [str(get_workspaces_root())]
    save_dir = get_agy_sessions_dir()
    save_dir.mkdir(parents=True, exist_ok=True)
    app_data_dir = get_data_root() / "agy-appdata"
    app_data_dir.mkdir(parents=True, exist_ok=True)

    skills_dirs = [str(get_skills_root())]
    mcp_servers: list[types.McpServerConfig] = []
    node_exe = shutil.which("node")
    bridge = get_mcp_bridge_path()
    if include_mcp and node_exe and bridge.exists():
        mcp_servers.append(
            types.McpStdioServer(
                name="ultron_engineering",
                command=node_exe,
                args=[str(bridge)],
            )
        )

    subagents = build_council_subagents()
    subagent_names = [s.name for s in subagents]
    policies = build_ultron_policies(workspaces=workspaces, mcp_servers=mcp_servers)
    hooks_list = [
        KillSwitchGuardHook(),
        AntiLoopBreakerHook(max_identical_calls=2),
        RecoveryToolErrorHook(),
        AuditPostToolHook(),
    ]
    tools = [
        search_ultron_memory,
        save_ultron_memory,
        windows_perceive,
        windows_send_action,
        stage_file_proposal,
        run_self_diagnostics,
    ]
    system_instructions = (
        "You are ULTRON Supreme Orchestrator. Coordinate your 8-member Multi-Agent Council "
        "(planner, researcher, windows_agent, engineer, verifier, recovery, learning, security), "
        "search 5-tier memory before planning, never repeat failed identical calls, stage workspace changes "
        "for owner approval, and verify outcomes independently."
    )

    conv_id = conversation_id if (conversation_id and len(conversation_id) >= 32) else None

    eff_local_base, eff_local_model, _ = _should_use_local(
        model=model,
        local_openai_base_url=local_openai_base_url,
        local_openai_model=local_openai_model,
    )

    if eff_local_base and eff_local_model:
        if activate_subagents is None:
            probe = probe_local_openai_endpoint(eff_local_base, eff_local_model, timeout=0.6)
            subagents_ready = bool(probe.get("ok")) and (probe.get("modelFound") is not False)
        else:
            subagents_ready = bool(activate_subagents)

        if subagents_ready:
            caps = types.CapabilitiesConfig(
                enable_subagents=True,
                agent_behavior=types.AgentBehavior.AUTONOMOUS,
                max_subagent_depth=3,
                allowed_subagents=subagent_names,
                enabled_tools=[
                    types.BuiltinTools.VIEW_FILE,
                    types.BuiltinTools.INVOKE_SUBAGENT,
                    types.BuiltinTools.FINISH,
                ],
            )
        else:
            caps = types.CapabilitiesConfig(
                enable_subagents=False,
                agent_behavior=types.AgentBehavior.MINIMAL,
                enabled_tools=[types.BuiltinTools.VIEW_FILE, types.BuiltinTools.FINISH],
            )

        local_kwargs: dict[str, Any] = {
            "model": eff_local_model,
            "base_url": eff_local_base,
            "system_instructions": system_instructions,
            "capabilities": caps,
            "tools": tools,
            "policies": policies,
            "hooks": hooks_list,
            "workspaces": workspaces,
            "save_dir": str(save_dir),
            "app_data_dir": str(app_data_dir),
            "skills_paths": skills_dirs,
            "budget_config": types.BudgetConfig(
                max_model_calls=16 if subagents_ready else 12,
                max_tool_calls=36 if subagents_ready else 24,
                max_total_tokens=min(max_total_tokens, 16_000),
            ),
            "compaction_config": types.CompactionConfig(token_threshold=min(max_total_tokens, 6_000)),
        }
        if subagents_ready:
            local_kwargs["subagents"] = subagents
            local_kwargs["mcp_servers"] = mcp_servers
        if conv_id:
            local_kwargs["conversation_id"] = conv_id
        return LocalOpenAIAgentConfig(**local_kwargs)

    caps = types.CapabilitiesConfig(
        enable_subagents=True,
        agent_behavior=types.AgentBehavior.AUTONOMOUS,
        max_subagent_depth=3,
        allowed_subagents=subagent_names,
        run_command_config=types.RunCommandConfig(enable_sandbox=True),
    )
    kwargs: dict[str, Any] = {
        "system_instructions": system_instructions,
        "capabilities": caps,
        "tools": tools,
        "policies": policies,
        "hooks": hooks_list,
        "mcp_servers": mcp_servers,
        "subagents": subagents,
        "workspaces": workspaces,
        "save_dir": str(save_dir),
        "app_data_dir": str(app_data_dir),
        "skills_paths": skills_dirs,
        "budget_config": types.BudgetConfig(
            max_model_calls=24,
            max_tool_calls=60,
            max_total_tokens=max_total_tokens,
        ),
        "compaction_config": types.CompactionConfig(token_threshold=50_000),
    }
    if conv_id:
        kwargs["conversation_id"] = conv_id
    if model:
        kwargs["model"] = model
    return LocalAgentConfig(**kwargs)


async def run_antigravity_prompt(
    prompt: str,
    *,
    model: str | None = None,
    local_openai_base_url: str | None = None,
    local_openai_model: str | None = None,
    conversation_id: str | None = None,
) -> dict[str, Any]:
    readiness = check_provider_readiness()
    eff_local_base, eff_local_model, _ = _should_use_local(
        model=model,
        local_openai_base_url=local_openai_base_url,
        local_openai_model=local_openai_model,
    )
    if not readiness["ready"] and not (eff_local_base and eff_local_model):
        return {
            "ok": False,
            "error": "No Gemini API key, Vertex ADC, or Local OpenAI endpoint configured.",
            "readiness": readiness,
        }
    if eff_local_base and eff_local_model:
        probe = probe_local_openai_endpoint(eff_local_base, eff_local_model, timeout=1.5)
        if not probe["ok"]:
            return {
                "ok": False,
                "error": f"Local OpenAI server at {eff_local_base} is unreachable or unhealthy ({probe['error']}).",
                "readiness": readiness,
                "probe": probe,
            }

    cfg = build_ultron_agent_config(
        model=model,
        local_openai_base_url=eff_local_base,
        local_openai_model=eff_local_model,
        conversation_id=conversation_id,
    )
    async with Agent(config=cfg) as agent:
        resp = await agent.chat(prompt)
        text = await resp.text()
        usage = agent.conversation.total_usage
        return {
            "ok": True,
            "conversationId": agent.conversation_id or str(uuid.uuid4()),
            "text": text,
            "stopReason": str(getattr(resp, "stop_reason", "")),
            "usage": {
                "promptTokens": getattr(usage, "prompt_token_count", 0) if usage else 0,
                "candidateTokens": getattr(usage, "candidates_token_count", 0) if usage else 0,
                "thoughtTokens": getattr(usage, "thoughts_token_count", 0) if usage else 0,
                "totalTokens": getattr(usage, "total_token_count", 0) if usage else 0,
            },
        }
