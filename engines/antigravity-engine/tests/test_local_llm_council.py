from __future__ import annotations

import asyncio
import json
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ENGINE_ROOT = Path(__file__).resolve().parents[1]
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from google.antigravity import LocalAgentConfig, LocalOpenAIAgentConfig  # noqa: E402
from ultron_agy.council import (  # noqa: E402
    build_ultron_agent_config,
    check_provider_readiness,
    discover_local_openai_endpoint,
    normalize_local_openai_base,
    probe_local_openai_endpoint,
    resolve_control_center_local_config,
    run_antigravity_prompt,
)


def _get_unused_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture(autouse=True)
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    data_dir = tmp_path / "ultron_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("ULTRON_DATA_DIR", str(data_dir))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    monkeypatch.delenv("ULTRON_LOCAL_API_BASE", raising=False)
    monkeypatch.delenv("ULTRON_LOCAL_MODEL", raising=False)
    return data_dir


def test_control_center_local_model_wiring(isolated_env: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert normalize_local_openai_base("http://127.0.0.1:11434") == "http://127.0.0.1:11434/v1"
    assert normalize_local_openai_base("http://127.0.0.1:8080/v1/chat/completions") == "http://127.0.0.1:8080/v1"

    closed_port = _get_unused_port()
    closed_origin = f"http://127.0.0.1:{closed_port}"

    providers_file = isolated_env / "providers.json"
    providers_file.write_text(
        json.dumps(
            {
                "mode": "hybrid",
                "cloud": {"apiBase": "https://api.openai.com/v1", "model": "", "apiKeyEncrypted": ""},
                "local": {"apiBase": closed_origin, "model": "qwen2.5:1.5b", "apiKeyEncrypted": ""},
            }
        ),
        encoding="utf-8",
    )

    resolved = resolve_control_center_local_config()
    assert resolved["source"] == "control-center"
    assert resolved["apiBase"] == f"{closed_origin}/v1"
    assert resolved["model"] == "qwen2.5:1.5b"

    readiness = check_provider_readiness()
    assert readiness["ready"] is False  # configured but closed port is not reachable
    assert readiness["localOpenAIConfigured"] is True
    assert readiness["localReachable"] is False
    assert readiness["localSource"] == "control-center"
    assert readiness["localApiBase"] == f"{closed_origin}/v1"

    cfg = build_ultron_agent_config()
    assert isinstance(cfg, LocalOpenAIAgentConfig)
    assert cfg.model == "qwen2.5:1.5b"
    assert cfg.base_url == f"{closed_origin}/v1"
    assert cfg.compaction_config is not None
    assert cfg.compaction_config.token_threshold <= 6_000

    # Regression: mode=="local" must NOT report ready=True from GEMINI_API_KEY when local is unconfigured
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    providers_file.write_text(
        json.dumps({"mode": "local", "cloud": {}, "local": {"apiBase": closed_origin, "model": ""}}),
        encoding="utf-8",
    )
    local_mode_readiness = check_provider_readiness()
    assert local_mode_readiness["providerMode"] == "local"
    assert local_mode_readiness["localOpenAIConfigured"] is False
    assert local_mode_readiness["ready"] is False

    # Cloud mode must NOT auto-wire local config
    providers_file.write_text(
        json.dumps(
            {
                "mode": "cloud",
                "cloud": {"apiBase": "https://api.openai.com/v1", "model": "gpt-4o", "apiKeyEncrypted": ""},
                "local": {"apiBase": f"{closed_origin}/v1", "model": "qwen2.5:1.5b", "apiKeyEncrypted": ""},
            }
        ),
        encoding="utf-8",
    )
    assert isinstance(build_ultron_agent_config(), LocalAgentConfig)


def test_probe_discovery_and_unreachable_prompt(isolated_env: Path) -> None:
    class MockHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/v1/models":
                body = json.dumps({"data": [{"id": "qwen2.5:3b"}]}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    class OllamaTagsOnlyHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/api/tags":
                body = json.dumps({"models": [{"name": "qwen2.5:1.5b"}]}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()

    tags_srv = ThreadingHTTPServer(("127.0.0.1", 0), OllamaTagsOnlyHandler)
    tags_port = tags_srv.server_address[1]
    tags_thread = threading.Thread(target=tags_srv.serve_forever, daemon=True)
    tags_thread.start()

    try:
        probe = probe_local_openai_endpoint(f"http://127.0.0.1:{port}/v1", model="qwen2.5:3b", timeout=1.0)
        assert probe["ok"] is True
        assert probe["reachable"] is True
        assert probe["modelFound"] is True

        disc = discover_local_openai_endpoint(ports=(port,), timeout=1.0)
        assert disc["found"] is True
        assert disc["port"] == port

        # Regression: /api/tags fallback must evaluate modelFound accurately
        tags_hit = probe_local_openai_endpoint(f"http://127.0.0.1:{tags_port}/v1", model="qwen2.5:1.5b", timeout=1.0)
        assert tags_hit["ok"] is True
        assert tags_hit["modelFound"] is True
        tags_miss = probe_local_openai_endpoint(f"http://127.0.0.1:{tags_port}/v1", model="missing:7b", timeout=1.0)
        assert tags_miss["ok"] is True
        assert tags_miss["modelFound"] is False
    finally:
        srv.shutdown()
        srv.server_close()
        tags_srv.shutdown()
        tags_srv.server_close()

    # Now port is closed -> run_antigravity_prompt must fail cleanly with probe diagnostic
    (isolated_env / "providers.json").write_text(
        json.dumps(
            {
                "mode": "local",
                "local": {"apiBase": f"http://127.0.0.1:{port}/v1", "model": "qwen2.5:3b"},
            }
        ),
        encoding="utf-8",
    )
    offline_cfg = build_ultron_agent_config()
    assert isinstance(offline_cfg, LocalOpenAIAgentConfig)
    assert offline_cfg.capabilities.enable_subagents is False
    assert not list(getattr(offline_cfg, "subagents", []) or [])

    res = asyncio.run(run_antigravity_prompt("Hello local ULTRON"))
    assert res["ok"] is False
    assert "unreachable" in res["error"].lower()


def test_council_subagents_activate_when_local_provider_ready(isolated_env: Path) -> None:
    class LiveCouncilHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/v1/models":
                body = json.dumps({"data": [{"id": "qwen2.5:1.5b"}]}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(length).decode("utf-8", errors="replace")
            req_body = json.loads(raw or "{}")
            if req_body.get("stream"):
                sse = (
                    "data: "
                    + json.dumps(
                        {
                            "id": "chatcmpl-council",
                            "object": "chat.completion.chunk",
                            "choices": [{"index": 0, "delta": {"role": "assistant", "content": "Council ready."}, "finish_reason": None}],
                        }
                    )
                    + "\n\n"
                    + "data: "
                    + json.dumps(
                        {
                            "id": "chatcmpl-council",
                            "object": "chat.completion.chunk",
                            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                        }
                    )
                    + "\n\n"
                    + "data: [DONE]\n\n"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(sse)))
                self.end_headers()
                self.wfile.write(sse)
                return
            body = json.dumps(
                {
                    "id": "chatcmpl-council",
                    "object": "chat.completion",
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": "Council ready."}, "finish_reason": "stop"}],
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), LiveCouncilHandler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()

    try:
        (isolated_env / "providers.json").write_text(
            json.dumps(
                {
                    "mode": "local",
                    "local": {"apiBase": f"http://127.0.0.1:{port}/v1", "model": "qwen2.5:1.5b"},
                }
            ),
            encoding="utf-8",
        )
        readiness = check_provider_readiness()
        assert readiness["ready"] is True

        cfg = build_ultron_agent_config()
        assert isinstance(cfg, LocalOpenAIAgentConfig)
        assert cfg.capabilities.enable_subagents is True
        assert len(cfg.subagents or []) == 8
        assert [s.name for s in cfg.subagents] == [
            "planner",
            "researcher",
            "windows_agent",
            "engineer",
            "verifier",
            "recovery",
            "learning",
            "security",
        ]
        assert any(m.name == "ultron_engineering" for m in (cfg.mcp_servers or []))

        res = asyncio.run(run_antigravity_prompt("Verify active council"))
        assert res["ok"] is True
        assert "Council ready" in res["text"]
    finally:
        srv.shutdown()
        srv.server_close()
