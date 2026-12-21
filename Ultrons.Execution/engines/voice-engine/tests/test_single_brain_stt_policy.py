from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

import pytest


WORKER = Path(__file__).resolve().parents[1] / "linux_mic_capture.py"


def test_whisper_does_not_import_or_download_auxiliary_weights_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ULTRON_ENABLE_AUXILIARY_STT_MODEL", raising=False)
    trap = types.ModuleType("faster_whisper")

    def forbidden_download(*args, **kwargs):
        raise AssertionError("WhisperModel must not be constructed without explicit opt-in")

    trap.WhisperModel = forbidden_download  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "faster_whisper", trap)

    spec = importlib.util.spec_from_file_location("ultron_mic_worker_test", WORKER)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    with pytest.raises(RuntimeError, match="disabled by the single-Brain default"):
        module._get_whisper_model("tiny")
