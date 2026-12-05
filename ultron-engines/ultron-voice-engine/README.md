# ULTRON Windows Voice Engine

Windows microphone capture uses WinMM through the native Python worker and keeps raw audio in memory. It can hand transcripts to the single ULTRON Brain Model.

## Single-Brain default

The optional `faster-whisper` STT model is a separate model download and is **disabled by default**. By default, the worker does not import or instantiate `WhisperModel`, and does not download Whisper weights.

- Windows SAPI speech recognition is attempted for supported English language modes.
- Bengali/mixed-language local Whisper transcription requires an explicit auxiliary model opt-in.
- To enable the optional auxiliary Whisper model, set `ULTRON_ENABLE_AUXILIARY_STT_MODEL=1` in the ULTRON user environment.
- The optional model size is selected through `ULTRON_WHISPER_MODEL` (`tiny`, `base` or `small`).
- The auxiliary model may download weights from its provider if they are not cached. Enable this only when that additional model download is intentional.

The default one-model installation therefore remains one local Brain Model. Voice transcription quality and language coverage are limited when auxiliary Whisper is disabled.
