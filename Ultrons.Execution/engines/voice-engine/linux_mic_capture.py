"""ULTRON Linux Built-in Microphone Capture & Single-Brain STT Worker.

Uses PipeWire (`pw-record` / `wpctl`) or ALSA (`arecord`) to enumerate and sample
Linux microphones in memory without storing raw audio by default.
Auxiliary `faster-whisper` weights are disabled by default per Single-Brain policy
unless `ULTRON_ENABLE_AUXILIARY_STT_MODEL=1` is explicitly set.
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path
from typing import Any

_WHISPER_MODELS: dict[str, Any] = {}
_RUST_AUDIO_LIB: Any = None
_RUST_AUDIO_LOADED = False


def _load_rust_audio() -> Any:
    global _RUST_AUDIO_LIB, _RUST_AUDIO_LOADED
    if _RUST_AUDIO_LOADED:
        return _RUST_AUDIO_LIB
    _RUST_AUDIO_LOADED = True
    so_path = Path(__file__).resolve().parents[1] / "native-fast" / "libultron_fast.so"
    if so_path.is_file():
        try:
            lib = ctypes.CDLL(str(so_path))
            lib.ultron_audio_frame_stats.argtypes = [
                ctypes.c_char_p, ctypes.c_int,
                ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
                ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
            ]
            lib.ultron_audio_frame_stats.restype = None
            lib.ultron_audio_spectrum_24.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.POINTER(ctypes.c_double)]
            lib.ultron_audio_spectrum_24.restype = None
            _RUST_AUDIO_LIB = lib
        except Exception:
            _RUST_AUDIO_LIB = None
    return _RUST_AUDIO_LIB


def _frame_stats(frame_bytes: bytes) -> tuple[float, float, float, float]:
    count = len(frame_bytes) // 2
    if count <= 0:
        return 0.0, 0.0, -96.0, 0.0
    rust = _load_rust_audio()
    rms, peak, dbfs, zcr = ctypes.c_double(), ctypes.c_double(), ctypes.c_double(), ctypes.c_double()
    rust.ultron_audio_frame_stats(frame_bytes, count * 2, ctypes.byref(rms), ctypes.byref(peak), ctypes.byref(dbfs), ctypes.byref(zcr))
    return rms.value, peak.value, dbfs.value, zcr.value


SAMPLE_RATE = 16000
VAD_FRAME_MS = 20
VAD_FRAME_SAMPLES = (SAMPLE_RATE * VAD_FRAME_MS) // 1000  # 320 samples
VAD_FRAME_BYTES = VAD_FRAME_SAMPLES * 2                   # 640 bytes (s16le)


def select_builtin_device(device_index: int | None = None) -> dict[str, Any]:
    devs = list_devices().get("devices") or []
    if device_index is not None:
        hit = next((d for d in devs if d.get("index") == device_index), None)
        if hit:
            return hit
    return next((d for d in devs if d.get("default")), devs[0] if devs else {"index": -1, "name": "PipeWire Default Source"})


class LinuxMicStream:
    """Streaming non-blocking PCM reader backed by PipeWire `pw-record` (16 kHz mono s16)."""

    def __init__(self, device_index: int | None = None, chunk_bytes: int = 2048):
        self.device_index = device_index
        self.chunk_bytes = chunk_bytes
        self._proc: subprocess.Popen[bytes] | None = None

    def open(self) -> None:
        rec_bin = shutil.which("pw-record") or shutil.which("arecord")
        if not rec_bin:
            raise RuntimeError("Neither pw-record nor arecord is installed.")
        if os.path.basename(rec_bin) == "pw-record":
            cmd = [rec_bin, "--rate=16000", "--channels=1", "--format=s16"]
            if self.device_index is not None and self.device_index > 0:
                cmd.append(f"--target={int(self.device_index)}")
            cmd.append("-")
        else:
            cmd = [rec_bin, "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"]
        self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if self._proc.stdout is not None:
            os.set_blocking(self._proc.stdout.fileno(), False)

    def read_ready_chunks(self) -> list[bytes]:
        if not self._proc or not self._proc.stdout:
            return []
        chunks: list[bytes] = []
        while True:
            try:
                data = os.read(self._proc.stdout.fileno(), self.chunk_bytes)
                if not data:
                    break
                chunks.append(data)
            except BlockingIOError:
                break
        return chunks

    def close(self) -> None:
        if self._proc is not None:
            try:
                self._proc.terminate()
                self._proc.wait(timeout=1.0)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
            self._proc = None


def transcribe_pcm_in_memory(pcm: bytes, language: str = "auto", model_size: str = "tiny") -> dict[str, Any]:
    if not pcm:
        return {"ok": False, "text": "", "error": "Empty audio buffer."}
    model = _get_whisper_model(model_size)
    with tempfile.NamedTemporaryFile(prefix="ultron-stt-", suffix=".wav", delete=False) as tf:
        wav_path = Path(tf.name)
    try:
        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(SAMPLE_RATE)
            wf.writeframes(pcm)
        lang_arg = None if not language or language == "auto" else language
        segments, _ = model.transcribe(str(wav_path), language=lang_arg)
        text = " ".join(s.text.strip() for s in segments if getattr(s, "text", "").strip()).strip()
        return {"ok": True, "text": text}
    finally:
        try:
            wav_path.unlink(missing_ok=True)
        except Exception:
            pass


def _is_auxiliary_stt_enabled() -> bool:
    return os.environ.get("ULTRON_ENABLE_AUXILIARY_STT_MODEL", "").strip().lower() in {"1", "true", "yes"}


def _get_whisper_model(model_size: str = "tiny") -> Any:
    if not _is_auxiliary_stt_enabled():
        raise RuntimeError(
            "Local auxiliary Whisper STT model is disabled by the single-Brain default "
            "(set ULTRON_ENABLE_AUXILIARY_STT_MODEL=1 to enable an auxiliary STT model)."
        )
    if model_size in _WHISPER_MODELS:
        return _WHISPER_MODELS[model_size]
    from faster_whisper import WhisperModel  # type: ignore

    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    _WHISPER_MODELS[model_size] = model
    return model


def list_devices() -> dict[str, Any]:
    devices: list[dict[str, Any]] = []
    if shutil.which("wpctl"):
        try:
            proc = subprocess.run(["wpctl", "status"], capture_output=True, text=True, timeout=3.0)
            in_sources = False
            for line in proc.stdout.splitlines():
                stripped = re.sub(r"^[│├└─\s]+", "", line).strip()
                if stripped.startswith("Sources:"):
                    in_sources = True
                    continue
                if in_sources and stripped.startswith(("Devices:", "Filters:", "Streams:", "Video", "Settings", "Sinks:", "Endpoints:")):
                    break
                if in_sources:
                    m = re.search(r"(\*)?\s*(\d+)\.\s+(.+?)(?:\s+\[vol:.*\])?$", stripped)
                    if m:
                        devices.append({
                            "index": int(m.group(2)),
                            "name": m.group(3).strip(),
                            "default": bool(m.group(1)),
                            "builtIn": True,
                            "backend": "pipewire_wpctl",
                        })
        except Exception:
            pass
    built_in = next((d for d in devices if d.get("default")), devices[0] if devices else None)
    return {"ok": True, "backend": "pipewire_wpctl", "devices": devices, "builtInDevice": built_in}


def _compute_spectrum_24_pcm(frame_bytes: bytes) -> list[float]:
    if len(frame_bytes) < 2:
        return [0.0] * 24
    rust = _load_rust_audio()
    bands = (ctypes.c_double * 24)()
    rust.ultron_audio_spectrum_24(frame_bytes, len(frame_bytes), bands)
    return [float(bands[i]) for i in range(24)]


def probe_microphone(duration_sec: float = 0.35, device_index: int | None = None) -> dict[str, Any]:
    devs = list_devices()
    rec_bin = shutil.which("pw-record") or shutil.which("arecord")
    if not rec_bin:
        return {"ok": False, "error": "Neither pw-record nor arecord is installed.", "rawAudioStored": False}

    dur = max(0.15, min(5.0, float(duration_sec)))
    tmp = Path(tempfile.mktemp(prefix="ultron-voice-", suffix=".wav"))
    try:
        if os.path.basename(rec_bin) == "pw-record":
            cmd = ["timeout", f"{dur:.2f}s", rec_bin, "--rate=16000", "--channels=1"]
            if device_index is not None and device_index > 0:
                cmd.append(f"--target={int(device_index)}")
            cmd.append(str(tmp))
            subprocess.run(cmd, capture_output=True, timeout=dur + 3.0)
        else:
            subprocess.run(
                [rec_bin, "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", str(max(1, int(round(dur)))), str(tmp)],
                capture_output=True,
                timeout=dur + 3.0,
            )
        if not tmp.is_file() or tmp.stat().st_size < 64:
            return {"ok": False, "error": "Microphone probe produced no samples.", "rawAudioStored": False}
        with wave.open(str(tmp), "rb") as wf:
            frames = wf.readframes(wf.getnframes())
        count = len(frames) // 2
        if count == 0:
            return {"ok": False, "error": "Captured 0 audio samples.", "rawAudioStored": False}
        rms, _peak, dbfs, _zcr = _frame_stats(frames)
        return {
            "ok": True,
            "device": devs.get("builtInDevice"),
            "dbfs": dbfs,
            "rms": round(rms, 5),
            "chunks": count,
            "bands": _compute_spectrum_24_pcm(frames),
            "rawAudioStored": False,
        }
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


def listen_once(duration_sec: float = 7.0, device_index: int | None = None, language: str = "auto", model_size: str = "tiny") -> dict[str, Any]:
    devs = list_devices()
    rec_bin = shutil.which("pw-record") or shutil.which("arecord")
    if not rec_bin:
        return {"ok": False, "text": "", "error": "Neither pw-record nor arecord is installed.", "rawAudioStored": False}
    dur = max(1.0, min(15.0, float(duration_sec)))
    tmp = Path(tempfile.mktemp(prefix="ultron-listen-", suffix=".wav"))
    try:
        if os.path.basename(rec_bin) == "pw-record":
            cmd = ["timeout", f"{dur:.2f}s", rec_bin, "--rate=16000", "--channels=1", "--format=s16"]
            if device_index is not None and device_index > 0:
                cmd.append(f"--target={int(device_index)}")
            cmd.append(str(tmp))
            subprocess.run(cmd, capture_output=True, timeout=dur + 3.0)
        else:
            subprocess.run(
                [rec_bin, "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", str(int(round(dur))), str(tmp)],
                capture_output=True,
                timeout=dur + 3.0,
            )
        if not tmp.is_file() or tmp.stat().st_size <= 44:
            return {"ok": False, "text": "", "device": devs.get("builtInDevice"), "error": "No speech captured.", "rawAudioStored": False}
        with wave.open(str(tmp), "rb") as wf:
            pcm = wf.readframes(wf.getnframes())
        stt = transcribe_pcm_in_memory(pcm, language=language, model_size=model_size)
        return {
            "ok": bool(stt.get("ok")),
            "text": stt.get("text", ""),
            "language": language,
            "device": devs.get("builtInDevice"),
            "backend": "linux-pipewire-whisper",
            "rawAudioStored": False,
        }
    except Exception as exc:
        return {"ok": False, "text": "", "device": devs.get("builtInDevice"), "error": str(exc), "rawAudioStored": False}
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


class LocalAdaptiveVad:
    """Sub-200ms local Energy + Zero-Crossing-Rate adaptive VAD (60ms speech onset)."""

    def __init__(
        self,
        min_rms: float = 0.014,
        noise_multiplier: float = 2.6,
        onset_frames: int = 3,
        silence_hangover_frames: int = 28,
        zcr_min: float = 0.012,
        zcr_max: float = 0.48,
    ):
        self.min_rms = min_rms
        self.noise_multiplier = noise_multiplier
        self.onset_frames = max(1, onset_frames)
        self.silence_hangover_frames = max(5, silence_hangover_frames)
        self.zcr_min = zcr_min
        self.zcr_max = zcr_max
        self.noise_floor = 0.004
        self.speaking = False
        self.voiced_run = 0
        self.silence_run = 0
        self.speech_pcm = bytearray()
        self.speech_frames = 0

    def analyze_frame(self, frame_bytes: bytes) -> dict[str, Any]:
        count = len(frame_bytes) // 2
        if count <= 0:
            return {"rms": 0.0, "peak": 0.0, "dbfs": -96.0, "zcr": 0.0, "voiced": False, "transition": None}
        rms, peak_norm, dbfs, zcr = _frame_stats(frame_bytes)
        threshold = max(self.min_rms, self.noise_floor * self.noise_multiplier)
        voiced = bool(rms >= threshold and self.zcr_min <= zcr <= self.zcr_max)

        transition: str | None = None
        completed_pcm = b""
        duration_ms = 0

        if not self.speaking:
            if voiced:
                self.voiced_run += 1
                self.speech_pcm.extend(frame_bytes[: count * 2])
                if self.voiced_run >= self.onset_frames:
                    self.speaking = True
                    self.silence_run = 0
                    self.speech_frames = self.voiced_run
                    transition = "speech_start"
            else:
                self.voiced_run = 0
                self.speech_pcm.clear()
                self.noise_floor = 0.95 * self.noise_floor + 0.05 * min(rms, 0.05)
        else:
            self.speech_pcm.extend(frame_bytes[: count * 2])
            self.speech_frames += 1
            if voiced:
                self.silence_run = 0
            else:
                self.silence_run += 1
                if self.silence_run >= self.silence_hangover_frames or self.speech_frames >= 750:
                    self.speaking = False
                    self.voiced_run = 0
                    self.silence_run = 0
                    duration_ms = self.speech_frames * VAD_FRAME_MS
                    completed_pcm = bytes(self.speech_pcm)
                    self.speech_pcm.clear()
                    self.speech_frames = 0
                    transition = "speech_end"

        return {
            "rms": round(rms, 5),
            "peak": round(peak_norm, 5),
            "dbfs": dbfs,
            "zcr": round(zcr, 4),
            "noiseFloor": round(self.noise_floor, 5),
            "voiced": voiced,
            "speaking": self.speaking,
            "transition": transition,
            "onsetLatencyMs": self.onset_frames * VAD_FRAME_MS,
            "durationMs": duration_ms,
            "completedPcm": completed_pcm,
            "pcm": frame_bytes[: count * 2],
        }


class LocalWakeWordDetector:
    """Lazy offline OpenWakeWord detector (1280-sample / 80ms chunks @ 16kHz)."""

    CHUNK_SAMPLES = 1280
    CHUNK_BYTES = CHUNK_SAMPLES * 2

    def __init__(self, threshold: float = 0.55, cooldown_sec: float = 2.0) -> None:
        self.threshold = threshold
        self.cooldown_sec = cooldown_sec
        self._model: Any = None
        self._np: Any = None
        self._buf = bytearray()
        self._last_hit_at = 0.0
        self.available = False
        self.models_loaded: list[str] = []

    def load(self) -> dict[str, Any]:
        if self._model is not None:
            return {"ok": True, "models": self.models_loaded}
        import numpy as np  # type: ignore
        import openwakeword  # type: ignore
        from openwakeword.model import Model  # type: ignore

        data_root = Path(os.environ.get("ULTRON_DATA_DIR") or (Path.home() / ".local" / "share" / "ultron"))
        custom_dir = data_root / "wakewords"
        custom_paths = sorted(str(p) for p in custom_dir.glob("*.onnx")) if custom_dir.is_dir() else []
        builtin_dir = Path(openwakeword.__file__).resolve().parent / "resources" / "models"
        builtin_jarvis = builtin_dir / "hey_jarvis_v0.1.onnx"
        model_paths = list(custom_paths)
        if builtin_jarvis.is_file() and str(builtin_jarvis) not in model_paths:
            model_paths.append(str(builtin_jarvis))
        if not model_paths:
            return {"ok": False, "error": "No .onnx wakeword models found on disk."}

        self._np = np
        self._model = Model(wakeword_model_paths=model_paths)
        self.models_loaded = [Path(p).stem for p in model_paths]
        self.available = True
        return {"ok": True, "models": self.models_loaded}

    @staticmethod
    def _map_agent_id(label: str) -> str:
        low = label.lower()
        if "jarvis" in low or "জার্ভিস" in low:
            return "JARVIS"
        if "maya" in low or "mia" in low or "মিয়া" in low:
            return "MAYA"
        if "friday" in low or "ফ্রাইডে" in low:
            return "FRIDAY"
        if "prerona" in low or "প্রের" in low:
            return "PRERONA"
        return "ULTRON"

    def feed_frame(self, frame_bytes: bytes) -> dict[str, Any] | None:
        if not self.available or self._model is None or self._np is None:
            return None
        self._buf.extend(frame_bytes)
        hit = None
        while len(self._buf) >= self.CHUNK_BYTES:
            chunk = bytes(self._buf[: self.CHUNK_BYTES])
            del self._buf[: self.CHUNK_BYTES]
            arr = self._np.frombuffer(chunk, dtype=self._np.int16)
            scores = self._model.predict(arr)
            if not isinstance(scores, dict):
                continue
            now = time.monotonic()
            for label, raw_score in scores.items():
                score = float(raw_score)
                if score >= self.threshold and (now - self._last_hit_at) >= self.cooldown_sec:
                    self._last_hit_at = now
                    hit = {
                        "event": "wake_word",
                        "wakeWord": str(label),
                        "agentId": self._map_agent_id(str(label)),
                        "score": round(score, 3),
                        "backend": "openwakeword_onnx",
                    }
                    break
        return hit


def run_vad_daemon(device_index: int | None = None, language: str = "auto", model_size: str = "tiny") -> int:
    """Persistent PipeWire/ALSA local VAD + sub-200ms barge-in streaming daemon."""
    dev = select_builtin_device(device_index)
    mode = "always_on"
    tts_active = False
    vad = LocalAdaptiveVad()
    wakeword = LocalWakeWordDetector()
    wakeword_enabled = os.environ.get("ULTRON_ENABLE_WAKEWORD", "").strip().lower() in {"1", "true", "yes"}
    if wakeword_enabled:
        try:
            wakeword.load()
        except Exception:
            pass
    stream = LinuxMicStream(device_index=device_index, chunk_bytes=VAD_FRAME_BYTES)
    print(json.dumps({
        "event": "status",
        "backend": "linux-pipewire-vad",
        "device": dev,
        "frameMs": VAD_FRAME_MS,
        "wakeWordModels": wakeword.models_loaded,
    }), flush=True)
    try:
        stream.open()
    except Exception as exc:
        print(json.dumps({"event": "error", "error": str(exc)}), flush=True)
        return 1

    pcm_buf = bytearray()
    last_level_emit = 0.0
    try:
        while True:
            # Non-blocking control commands from voice-service.mjs
            try:
                ready, _, _ = select.select([sys.stdin], [], [], 0.0)
                if ready:
                    line = sys.stdin.readline()
                    if not line:
                        break
                    cmd_obj = json.loads(line.strip())
                    cmd = str(cmd_obj.get("cmd") or "").lower()
                    if cmd == "stop":
                        break
                    if cmd == "set_mode":
                        mode = str(cmd_obj.get("mode") or mode).lower()
                        if cmd_obj.get("language"):
                            language = str(cmd_obj["language"])
                        if cmd_obj.get("whisperModel"):
                            model_size = str(cmd_obj["whisperModel"])
                        if cmd_obj.get("wakeWord") is not None:
                            wakeword_enabled = bool(cmd_obj.get("wakeWord"))
                            if wakeword_enabled and not wakeword.available:
                                try:
                                    wakeword.load()
                                except Exception:
                                    pass
                        print(json.dumps({"event": "status", "mode": mode, "device": dev, "wakeWordModels": wakeword.models_loaded}), flush=True)
                    elif cmd == "set_tts_active":
                        tts_active = bool(cmd_obj.get("active"))
            except Exception:
                pass

            if mode in {"off", "muted"}:
                time.sleep(0.05)
                continue

            chunks = stream.read_ready_chunks()
            if not chunks:
                time.sleep(0.008)
                continue
            for ch in chunks:
                pcm_buf.extend(ch)

            while len(pcm_buf) >= VAD_FRAME_BYTES:
                frame = bytes(pcm_buf[:VAD_FRAME_BYTES])
                del pcm_buf[:VAD_FRAME_BYTES]
                if wakeword_enabled and wakeword.available and not tts_active:
                    ww_hit = wakeword.feed_frame(frame)
                    if ww_hit:
                        print(json.dumps(ww_hit), flush=True)
                res = vad.analyze_frame(frame)
                now = time.monotonic()

                if res["transition"] == "speech_start":
                    print(json.dumps({
                        "event": "speech_start",
                        "rms": res["rms"],
                        "dbfs": res["dbfs"],
                        "latencyMs": res["onsetLatencyMs"],
                        "bargeIn": bool(tts_active),
                        "device": dev,
                    }), flush=True)
                elif res["transition"] == "speech_end":
                    print(json.dumps({
                        "event": "speech_end",
                        "durationMs": res["durationMs"],
                        "device": dev,
                    }), flush=True)
                    if res["completedPcm"] and res["durationMs"] >= 180:
                        if _is_auxiliary_stt_enabled():
                            try:
                                stt = transcribe_pcm_in_memory(res["completedPcm"], language=language, model_size=model_size)
                                print(json.dumps({
                                    "event": "utterance",
                                    "ok": bool(stt.get("ok")),
                                    "text": stt.get("text", ""),
                                    "language": language,
                                    "durationMs": res["durationMs"],
                                    "backend": "linux-pipewire-vad-whisper",
                                }), flush=True)
                            except Exception as exc:
                                print(json.dumps({"event": "utterance", "ok": False, "durationMs": res["durationMs"], "backend": "vad-only", "note": str(exc)}), flush=True)
                        else:
                            print(json.dumps({
                                "event": "utterance",
                                "ok": False,
                                "durationMs": res["durationMs"],
                                "pcmBytes": len(res["completedPcm"]),
                                "backend": "linux-pipewire-vad-only",
                                "note": "Local VAD utterance captured (in-memory only); send to live multimodal brain or enable STT.",
                            }), flush=True)

                if now - last_level_emit >= 0.10:
                    last_level_emit = now
                    print(json.dumps({
                        "event": "level",
                        "rms": res["rms"],
                        "peak": res["peak"],
                        "dbfs": res["dbfs"],
                        "noiseFloor": res["noiseFloor"],
                        "speaking": res["speaking"],
                        "bands": _compute_spectrum_24_pcm(frame),
                        "device": dev,
                    }), flush=True)
    finally:
        stream.close()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ULTRON Linux Voice Capture Worker")
    parser.add_argument("action", choices=["devices", "probe", "listen", "daemon"], nargs="?", default=None)
    parser.add_argument("--list-devices", action="store_true")
    parser.add_argument("--probe-level", action="store_true")
    parser.add_argument("--listen-once", action="store_true")
    parser.add_argument("--daemon", action="store_true")
    parser.add_argument("--duration", type=float, default=0.35)
    parser.add_argument("--device-index", type=int, default=None)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--whisper-model", default="tiny")
    args = parser.parse_args(argv)

    if args.list_devices or args.action == "devices" or (
        not args.probe_level and not args.listen_once and not args.daemon and args.action is None
    ):
        print(json.dumps(list_devices()))
        return 0
    if args.probe_level or args.action == "probe":
        print(json.dumps(probe_microphone(args.duration, args.device_index)))
        return 0
    if args.listen_once or args.action == "listen":
        print(json.dumps(listen_once(args.duration, args.device_index, args.language, args.whisper_model)))
        return 0
    if args.daemon or args.action == "daemon":
        return run_vad_daemon(args.device_index, args.language, args.whisper_model)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
