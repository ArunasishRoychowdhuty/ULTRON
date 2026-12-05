"""ULTRON Windows Built-In Microphone Capture & Live VAD Worker.

Uses Windows winmm.dll (waveIn*) via ctypes + numpy to capture 16 kHz mono PCM
from the Windows built-in microphone (e.g. Microphone Array) strictly in memory.
Zero raw audio is written to disk.
"""
from __future__ import annotations

import argparse
import collections
import ctypes
import ctypes.wintypes as w
import gc
import io
import json
import math
import os
import subprocess
import sys
import threading
import time
import wave
from typing import Any

import numpy as np

SAMPLE_RATE = 16000
CHANNELS = 1
BITS_PER_SAMPLE = 16
CHUNK_MS = 100
CHUNK_SAMPLES = SAMPLE_RATE * CHUNK_MS // 1000
CHUNK_BYTES = CHUNK_SAMPLES * (BITS_PER_SAMPLE // 8) * CHANNELS
NUM_BUFFERS = 6
WHDR_DONE = 0x00000001
WAVE_MAPPER = 0xFFFFFFFF

BUILTIN_KEYWORDS = (
    "microphone array",
    "internal mic",
    "built-in",
    "builtin",
    "amd audio",
    "realtek",
    "intel",
)


class WAVEINCAPSW(ctypes.Structure):
    _fields_ = [
        ("wMid", w.WORD),
        ("wPid", w.WORD),
        ("vDriverVersion", w.UINT),
        ("szPname", w.WCHAR * 32),
        ("dwFormats", w.DWORD),
        ("wChannels", w.WORD),
        ("wReserved1", w.WORD),
    ]


class WAVEFORMATEX(ctypes.Structure):
    _fields_ = [
        ("wFormatTag", w.WORD),
        ("nChannels", w.WORD),
        ("nSamplesPerSec", w.DWORD),
        ("nAvgBytesPerSec", w.DWORD),
        ("nBlockAlign", w.WORD),
        ("wBitsPerSample", w.WORD),
        ("cbSize", w.WORD),
    ]


class WAVEHDR(ctypes.Structure):
    _fields_ = [
        ("lpData", ctypes.c_char_p),
        ("dwBufferLength", w.DWORD),
        ("dwBytesRecorded", w.DWORD),
        ("dwUser", ctypes.POINTER(ctypes.c_ulong)),
        ("dwFlags", w.DWORD),
        ("dwLoops", w.DWORD),
        ("lpNext", ctypes.c_void_p),
        ("reserved", ctypes.c_void_p),
    ]


def _get_winmm():
    if sys.platform != "win32":
        raise RuntimeError("Windows built-in mic capture requires Windows winmm.dll.")
    return ctypes.windll.winmm


def list_input_devices() -> list[dict[str, Any]]:
    winmm = _get_winmm()
    count = int(winmm.waveInGetNumDevs())
    devices: list[dict[str, Any]] = []
    for idx in range(count):
        caps = WAVEINCAPSW()
        rc = winmm.waveInGetDevCapsW(idx, ctypes.byref(caps), ctypes.sizeof(caps))
        if rc != 0:
            continue
        name = str(caps.szPname or f"Audio Input {idx}").strip()
        lower = name.lower()
        is_builtin = any(k in lower for k in BUILTIN_KEYWORDS)
        devices.append({
            "index": idx,
            "name": name,
            "channels": int(caps.wChannels),
            "isBuiltIn": is_builtin,
            "isDefault": idx == 0,
        })
    return devices


def select_builtin_device(preferred_index: int | None = None) -> dict[str, Any]:
    devices = list_input_devices()
    if not devices:
        return {"index": WAVE_MAPPER, "name": "Windows Default Microphone", "channels": 1, "isBuiltIn": True, "isDefault": True}
    if preferred_index is not None:
        for d in devices:
            if d["index"] == preferred_index:
                return d
    for d in devices:
        if d["isBuiltIn"]:
            return d
    return devices[0]


def compute_audio_metrics(samples: np.ndarray, bands_count: int = 24) -> dict[str, Any]:
    if samples.size == 0:
        return {"rms": 0.0, "peak": 0.0, "dbfs": -96.0, "bands": [0.0] * bands_count}
    rms = float(np.sqrt(np.mean(samples * samples)))
    peak = float(np.max(np.abs(samples)))
    dbfs = round(20.0 * math.log10(max(rms, 1e-5)), 1)
    fft = np.abs(np.fft.rfft(samples * np.hanning(samples.size)))
    bins = np.array_split(fft[1:min(len(fft), 160)], bands_count)
    bands = []
    for b in bins:
        val = float(np.mean(b)) if b.size else 0.0
        norm = min(1.0, math.log1p(val * 2.5) / 4.2)
        bands.append(round(norm, 3))
    return {"rms": round(rms, 5), "peak": round(peak, 5), "dbfs": dbfs, "bands": bands}


def pcm_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = SAMPLE_RATE) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(BITS_PER_SAMPLE // 8)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


class WinMicStream:
    def __init__(self, device_index: int = 0):
        self.winmm = _get_winmm()
        self.device_index = device_index
        self.hwi = w.HANDLE()
        self._buffers: list[ctypes.Array] = []
        self._headers: list[WAVEHDR] = []
        self._opened = False

    def open(self) -> None:
        if self._opened:
            return
        fmt = WAVEFORMATEX(1, CHANNELS, SAMPLE_RATE, SAMPLE_RATE * 2, 2, BITS_PER_SAMPLE, 0)
        rc = self.winmm.waveInOpen(ctypes.byref(self.hwi), self.device_index, ctypes.byref(fmt), 0, 0, 0)
        if rc != 0:
            raise RuntimeError(f"waveInOpen failed for device {self.device_index} (code={rc})")
        self._buffers = []
        self._headers = []
        for _ in range(NUM_BUFFERS):
            buf = ctypes.create_string_buffer(CHUNK_BYTES)
            hdr = WAVEHDR()
            hdr.lpData = ctypes.cast(buf, ctypes.c_char_p)
            hdr.dwBufferLength = CHUNK_BYTES
            self.winmm.waveInPrepareHeader(self.hwi, ctypes.byref(hdr), ctypes.sizeof(hdr))
            self.winmm.waveInAddBuffer(self.hwi, ctypes.byref(hdr), ctypes.sizeof(hdr))
            self._buffers.append(buf)
            self._headers.append(hdr)
        rc_start = self.winmm.waveInStart(self.hwi)
        if rc_start != 0:
            self.close()
            raise RuntimeError(f"waveInStart failed (code={rc_start})")
        self._opened = True

    def read_ready_chunks(self) -> list[bytes]:
        if not self._opened:
            return []
        out: list[bytes] = []
        for buf, hdr in zip(self._buffers, self._headers):
            if hdr.dwFlags & WHDR_DONE:
                n = int(hdr.dwBytesRecorded)
                if n > 0:
                    out.append(buf.raw[:n])
                hdr.dwFlags &= ~WHDR_DONE
                hdr.dwBytesRecorded = 0
                if not (hdr.dwFlags & 0x02):  # WHDR_PREPARED
                    if self.winmm.waveInPrepareHeader(self.hwi, ctypes.byref(hdr), ctypes.sizeof(hdr)) != 0:
                        continue
                self.winmm.waveInAddBuffer(self.hwi, ctypes.byref(hdr), ctypes.sizeof(hdr))
        return out

    def close(self) -> None:
        if not self.hwi.value:
            self._opened = False
            return
        try:
            self.winmm.waveInStop(self.hwi)
            self.winmm.waveInReset(self.hwi)
            for hdr in self._headers:
                self.winmm.waveInUnprepareHeader(self.hwi, ctypes.byref(hdr), ctypes.sizeof(hdr))
            self.winmm.waveInClose(self.hwi)
        finally:
            self.hwi = w.HANDLE()
            self._buffers = []
            self._headers = []
            self._opened = False


_whisper_model = None
_whisper_model_name = None
_whisper_lock = threading.Lock()

SOUTH_ASIAN_CONFUSION_LANGS = {"hi", "as", "ur", "ne", "mr", "pa", "sa", "sd", "si", "gu"}
HALLUCINATION_TEXTS = {
    "thank you", "thank you.", "thanks for watching", "thanks for watching.",
    "you", "bye", "bye.", "mbc", "subtitles by", "amara.org", "..."
}


def _get_whisper_model(model_size: str | None = None):
    global _whisper_model, _whisper_model_name
    if os.environ.get("ULTRON_ENABLE_AUXILIARY_STT_MODEL") != "1":
        raise RuntimeError("Auxiliary Whisper STT model is disabled by the single-Brain default.")
    target = (model_size or os.environ.get("ULTRON_WHISPER_MODEL", "tiny")).strip() or "tiny"
    if target not in ("tiny", "base", "small"):
        target = "base"
    with _whisper_lock:
        if _whisper_model is not None and _whisper_model_name == target:
            return _whisper_model
        from faster_whisper import WhisperModel  # type: ignore
        _whisper_model = None
        gc.collect()
        _whisper_model = WhisperModel(target, device="cpu", compute_type="int8", cpu_threads=4)
        _whisper_model_name = target
        return _whisper_model


def _unload_whisper_model() -> None:
    global _whisper_model, _whisper_model_name
    with _whisper_lock:
        _whisper_model = None
        _whisper_model_name = None
    gc.collect()


def _try_transcribe_faster_whisper(samples: np.ndarray, language: str, model_size: str | None = None) -> dict[str, Any] | None:
    try:
        model = _get_whisper_model(model_size)
    except Exception:
        return None
    is_auto = language in ("auto", "bilingual", "")
    lang_code = None if is_auto else language.split("-")[0].lower()
    prompt = "বাংলা এবং English কথা। ULTRON, নোটপ্যাড খোলো, ফটোশপ ইনস্টল করো, ইন্সটল কর, ছবি এডিট করো, আমার ফটো, open notepad, install Photoshop, edit photo, winget, search, check, system status." if (is_auto or lang_code == "bn") else None

    try:
        segments, info = model.transcribe(
            samples,
            language=lang_code,
            beam_size=2,
            best_of=2,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=prompt,
        )
        detected = str(getattr(info, "language", lang_code or "auto") or "auto")
        prob = float(getattr(info, "language_probability", 0.85) or 0.0)
        seg_list = list(segments)

        # Whisper sometimes tags Bengali phrases as Hindi/Assamese/Urdu; re-run explicitly as Bengali.
        if is_auto and (detected in SOUTH_ASIAN_CONFUSION_LANGS or (detected != "en" and detected != "bn" and prob < 0.72)):
            segments_bn, info_bn = model.transcribe(
                samples,
                language="bn",
                beam_size=2,
                best_of=2,
                vad_filter=True,
                condition_on_previous_text=False,
                initial_prompt=prompt,
            )
            seg_list = list(segments_bn)
            detected = "bn"
            prob = max(prob, float(getattr(info_bn, "language_probability", 0.8) or 0.8))
    except Exception:
        return None

    text = " ".join(seg.text.strip() for seg in seg_list).strip()
    if text.lower().strip(" .!?") in HALLUCINATION_TEXTS or len(text) < 2:
        text = ""
    return {
        "ok": bool(text),
        "text": text,
        "language": detected,
        "confidence": round(prob, 3),
        "backend": f"faster-whisper-{_whisper_model_name or 'base'}",
    }


def _try_transcribe_windows_sapi_wav(wav_bytes: bytes) -> dict[str, Any] | None:
    if sys.platform != "win32":
        return None
    import base64
    b64 = base64.b64encode(wav_bytes).decode("ascii")
    ps = (
        "Add-Type -AssemblyName System.Speech; "
        "$bytes = [Convert]::FromBase64String($env:ULTRON_WAV_B64); "
        "$ms = New-Object System.IO.MemoryStream(,$bytes); "
        "$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine; "
        "try { "
        "  $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); "
        "  $rec.SetInputToWaveStream($ms); "
        "  $parts = @(); $conf = 0.0; $n = 0; "
        "  while ($true) { $r = $rec.Recognize(); if ($null -eq $r) { break }; $parts += $r.Text; $conf += $r.Confidence; $n++ }; "
        "  $txt = ($parts -join ' ').Trim(); "
        "  @{ok=($txt.Length -gt 0); text=$txt; confidence=if($n -gt 0){[math]::Round($conf/$n,3)}else{0}} | ConvertTo-Json -Compress "
        "} finally { $rec.Dispose(); $ms.Dispose() }"
    )
    env = dict(os.environ, ULTRON_WAV_B64=b64)
    proc = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
        capture_output=True, text=True, timeout=12, env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    try:
        data = json.loads(proc.stdout.strip())
    except json.JSONDecodeError:
        return None
    return {
        "ok": bool(data.get("ok")),
        "text": str(data.get("text") or "").strip(),
        "language": "en-US",
        "confidence": float(data.get("confidence") or 0.0),
        "backend": "windows-sapi-en",
    }


def transcribe_pcm_in_memory(pcm_bytes: bytes, language: str = "auto", model_size: str | None = None) -> dict[str, Any]:
    if not pcm_bytes:
        return {"ok": False, "text": "", "language": language, "confidence": 0.0, "backend": "none"}
    samples = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    if 0.0008 < peak < 0.30:
        gain = min(12.0, 0.55 / peak)
        samples = np.clip(samples * gain, -1.0, 1.0)
    fw = _try_transcribe_faster_whisper(samples, language, model_size=model_size)
    if fw is not None:
        return fw
    if language in ("auto", "bilingual", "", "en-IN", "en-US", "en"):
        sapi = _try_transcribe_windows_sapi_wav(pcm_to_wav_bytes(pcm_bytes))
        if sapi is not None and sapi.get("ok") and float(sapi.get("confidence", 0.0)) >= 0.58:
            return sapi
    return {
        "ok": False,
        "text": "",
        "language": language,
        "confidence": 0.0,
        "backend": "vad-only",
        "note": "Speech energy captured from Windows built-in mic; bilingual STT model unavailable.",
    }


def probe_mic_level(device_index: int | None = None, duration_sec: float = 0.6) -> dict[str, Any]:
    dev = select_builtin_device(device_index)
    stream = WinMicStream(dev["index"])
    chunks: list[bytes] = []
    try:
        stream.open()
        deadline = time.monotonic() + max(0.2, min(duration_sec, 2.0))
        while time.monotonic() < deadline:
            time.sleep(0.06)
            chunks.extend(stream.read_ready_chunks())
    finally:
        stream.close()
    pcm = b"".join(chunks)
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0 if pcm else np.zeros(0, dtype=np.float32)
    metrics = compute_audio_metrics(samples)
    return {
        "ok": True,
        "device": dev,
        "chunks": len(chunks),
        "rawAudioStored": False,
        **metrics,
    }


class AlwaysOnVoiceDaemon:
    def __init__(self):
        self.lock = threading.Lock()
        self.mode = "off"  # off | standby | always_on | muted
        self.language = "auto"
        self.whisper_model = os.environ.get("ULTRON_WHISPER_MODEL", "tiny")
        self.device = select_builtin_device(None)
        self.running = True
        self.stream: WinMicStream | None = None
        self.emit_lock = threading.Lock()
        self._warming = False

    def emit(self, payload: dict[str, Any]) -> None:
        with self.emit_lock:
            sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    def _warmup_whisper_async(self, model_size: str) -> None:
        if os.environ.get("ULTRON_ENABLE_AUXILIARY_STT_MODEL") != "1":
            self.emit({"event": "model_status", "status": "disabled_auxiliary_model", "model": model_size})
            return
        with self.lock:
            if self._warming:
                return
            self._warming = True

        def work():
            try:
                self.emit({"event": "model_status", "status": "loading", "model": model_size})
                _get_whisper_model(model_size)
                self.emit({"event": "model_status", "status": "ready", "model": model_size})
            except Exception as exc:
                self.emit({"event": "model_status", "status": "error", "model": model_size, "error": str(exc)})
            finally:
                with self.lock:
                    self._warming = False

        threading.Thread(target=work, daemon=True).start()

    def set_config(self, mode: str | None = None, language: str | None = None, device_index: int | None = None, whisper_model: str | None = None) -> dict[str, Any]:
        with self.lock:
            if language:
                self.language = language
            if whisper_model in ("tiny", "base", "small"):
                self.whisper_model = whisper_model
            if device_index is not None:
                new_dev = select_builtin_device(device_index)
                if new_dev["index"] != self.device["index"]:
                    self._reopen_stream = True
                self.device = new_dev
            if mode in ("off", "standby", "always_on", "muted"):
                self.mode = mode
            cur_mode = self.mode
            cur_model = self.whisper_model
            res = {"mode": self.mode, "language": self.language, "whisperModel": self.whisper_model, "device": self.device}
        if cur_mode == "off":
            threading.Thread(target=_unload_whisper_model, daemon=True).start()
        elif cur_mode in ("always_on", "standby"):
            self._warmup_whisper_async(cur_model)
        return res

    def run(self) -> int:
        reader = threading.Thread(target=self._stdin_loop, daemon=True)
        reader.start()

        pre_roll: collections.deque[bytes] = collections.deque(maxlen=4)
        utt_chunks: list[bytes] = []
        speaking = False
        silence_chunks = 0
        noise_floor = 0.002
        last_level_emit = 0.0

        try:
            while self.running:
                with self.lock:
                    mode = self.mode
                    lang = self.language
                    wmodel = self.whisper_model
                    dev = self.device
                    reopen = getattr(self, "_reopen_stream", False)
                    if reopen:
                        self._reopen_stream = False

                if reopen and self.stream:
                    self.stream.close()
                    self.stream = None

                if mode == "off":
                    if self.stream:
                        self.stream.close()
                        self.stream = None
                    utt_chunks.clear()
                    speaking = False
                    time.sleep(0.1)
                    continue

                if self.stream is None:
                    try:
                        self.stream = WinMicStream(dev["index"])
                        self.stream.open()
                        self.emit({"event": "status", "ok": True, "mode": mode, "language": lang, "device": dev})
                    except Exception as exc:
                        self.emit({"event": "error", "ok": False, "error": str(exc), "device": dev})
                        time.sleep(0.8)
                        continue

                chunks = self.stream.read_ready_chunks()
                if not chunks:
                    time.sleep(0.03)
                    continue

                for pcm in chunks:
                    if mode == "muted":
                        utt_chunks.clear()
                        speaking = False
                        continue
                    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                    metrics = compute_audio_metrics(samples)
                    rms = metrics["rms"]

                    if not speaking:
                        noise_floor = 0.92 * noise_floor + 0.08 * min(rms, 0.04)
                    threshold = max(0.003, noise_floor * 2.4)
                    is_voice = rms >= threshold

                    now = time.monotonic()
                    if now - last_level_emit >= 0.09:
                        last_level_emit = now
                        self.emit({
                            "event": "level",
                            "mode": mode,
                            "speaking": speaking or is_voice,
                            "device": dev["name"],
                            **metrics,
                        })

                    if is_voice:
                        if not speaking:
                            speaking = True
                            utt_chunks = list(pre_roll)
                            silence_chunks = 0
                        utt_chunks.append(pcm)
                        silence_chunks = 0
                    else:
                        pre_roll.append(pcm)
                        if speaking:
                            utt_chunks.append(pcm)
                            silence_chunks += 1
                            if silence_chunks >= 8 or len(utt_chunks) >= 140:
                                captured = b"".join(utt_chunks)
                                utt_chunks.clear()
                                speaking = False
                                silence_chunks = 0
                                duration_ms = int(len(captured) / (SAMPLE_RATE * 2) * 1000)
                                if duration_ms >= 350:
                                    res = transcribe_pcm_in_memory(captured, lang, model_size=wmodel)
                                    self.emit({
                                        "event": "utterance",
                                        "mode": mode,
                                        "durationMs": duration_ms,
                                        "rawAudioStored": False,
                                        "device": dev["name"],
                                        **res,
                                    })
        finally:
            if self.stream:
                self.stream.close()
        return 0

    def _stdin_loop(self) -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            cmd = msg.get("cmd")
            if cmd == "stop":
                self.running = False
                break
            if cmd == "set_mode":
                cfg = self.set_config(
                    mode=msg.get("mode"),
                    language=msg.get("language"),
                    device_index=msg.get("deviceIndex"),
                    whisper_model=msg.get("whisperModel"),
                )
                self.emit({"event": "status", "ok": True, **cfg})
            elif cmd == "status":
                with self.lock:
                    self.emit({"event": "status", "ok": True, "mode": self.mode, "language": self.language, "device": self.device})


def listen_once_mic(
    device_index: int | None = None,
    timeout_sec: float = 7.0,
    language: str = "auto",
    model_size: str | None = None,
) -> dict[str, Any]:
    dev = select_builtin_device(device_index)
    stream = WinMicStream(dev["index"])
    max_sec = max(2.0, min(float(timeout_sec or 7.0), 15.0))
    pre_roll: collections.deque[bytes] = collections.deque(maxlen=4)
    utt_chunks: list[bytes] = []
    speaking = False
    silence_chunks = 0
    noise_floor = 0.002
    try:
        stream.open()
        deadline = time.monotonic() + max_sec
        while time.monotonic() < deadline:
            chunks = stream.read_ready_chunks()
            if not chunks:
                time.sleep(0.03)
                continue
            done_utterance = False
            for pcm in chunks:
                samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
                metrics = compute_audio_metrics(samples)
                rms = metrics["rms"]
                if not speaking:
                    noise_floor = 0.92 * noise_floor + 0.08 * min(rms, 0.04)
                threshold = max(0.003, noise_floor * 2.4)
                if rms >= threshold:
                    if not speaking:
                        speaking = True
                        utt_chunks = list(pre_roll)
                        silence_chunks = 0
                    utt_chunks.append(pcm)
                    silence_chunks = 0
                else:
                    pre_roll.append(pcm)
                    if speaking:
                        utt_chunks.append(pcm)
                        silence_chunks += 1
                        if silence_chunks >= 8 or len(utt_chunks) >= 140:
                            done_utterance = True
                            break
            if done_utterance:
                break
    finally:
        stream.close()

    captured = b"".join(utt_chunks) if utt_chunks else b""
    duration_ms = int(len(captured) / (SAMPLE_RATE * 2) * 1000)
    if duration_ms < 250:
        return {
            "ok": False,
            "text": "",
            "language": language,
            "confidence": 0.0,
            "backend": "winmm-hardware",
            "device": dev,
            "durationMs": duration_ms,
            "rawAudioStored": False,
            "note": "No speech detected on built-in Windows microphone.",
        }
    res = transcribe_pcm_in_memory(captured, language, model_size=model_size)
    return {
        **res,
        "device": dev,
        "durationMs": duration_ms,
        "rawAudioStored": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--list-devices", action="store_true")
    parser.add_argument("--probe-level", action="store_true")
    parser.add_argument("--listen-once", action="store_true")
    parser.add_argument("--duration", type=float, default=0.6)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--whisper-model", default=None)
    parser.add_argument("--device-index", type=int, default=None)
    parser.add_argument("--daemon", action="store_true")
    args = parser.parse_args()

    if args.list_devices:
        devs = list_input_devices()
        selected = select_builtin_device(args.device_index)
        print(json.dumps({"ok": True, "devices": devs, "builtInDevice": selected}, ensure_ascii=False))
        return 0
    if args.probe_level:
        print(json.dumps(probe_mic_level(args.device_index, args.duration), ensure_ascii=False))
        return 0
    if args.listen_once:
        print(json.dumps(
            listen_once_mic(args.device_index, args.duration, args.language, args.whisper_model),
            ensure_ascii=False,
        ))
        return 0
    if args.daemon:
        return AlwaysOnVoiceDaemon().run()
    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
