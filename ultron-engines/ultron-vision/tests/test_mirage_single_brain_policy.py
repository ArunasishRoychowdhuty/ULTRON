from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path


ENGINE_ROOT = Path(__file__).resolve().parents[1]
WORKER = ENGINE_ROOT / "mirage_worker.py"


def _run_worker(tmp_path: Path, extra_env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    image = tmp_path / "dummy.png"
    image.write_bytes(b"test-image-placeholder")
    env = os.environ.copy()
    env.pop("ULTRON_ENABLE_AUXILIARY_VISION_MODEL", None)
    env.pop("ULTRON_ALLOW_AUXILIARY_MODEL_DOWNLOAD", None)
    # Isolate the model cache so this test never observes a developer's weights.
    env["HOME"] = str(tmp_path / "home")
    env["USERPROFILE"] = str(tmp_path / "home")
    if extra_env:
        env.update(extra_env)
    return subprocess.run(
        [sys.executable, str(WORKER), "--image", str(image)],
        cwd=str(ENGINE_ROOT),
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )


def test_mirage_is_disabled_by_default_without_network_or_model_import(tmp_path: Path) -> None:
    result = _run_worker(tmp_path)
    assert result.returncode == 5
    payload = json.loads(result.stdout)
    assert payload["ok"] is False
    assert payload["error"] == "auxiliary_vision_model_disabled"


def test_mirage_does_not_download_a_second_model_without_explicit_download_opt_in(tmp_path: Path) -> None:
    result = _run_worker(tmp_path, {"ULTRON_ENABLE_AUXILIARY_VISION_MODEL": "1"})
    assert result.returncode == 6
    payload = json.loads(result.stdout)
    assert payload["ok"] is False
    assert payload["error"] == "auxiliary_vision_model_not_cached"
    assert "ULTRON_ALLOW_AUXILIARY_MODEL_DOWNLOAD=1" in payload["detail"]
