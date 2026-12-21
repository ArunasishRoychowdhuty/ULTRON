# ULTRON Linux Voice Engine

Linux microphone capture uses PipeWire (`pw-record` / `wpctl`) or ALSA (`arecord`) through `linux_mic_capture.py` and keeps raw audio in memory. It can hand transcripts to the single ULTRON Brain Model.

## Single-Brain default

The optional `faster-whisper` STT model is a separate model download and is **disabled by default**. By default, the worker does not import or instantiate `WhisperModel`, and does not download Whisper weights.

- Spoken output uses Linux Speech Dispatcher (`spd-say`).
- To enable the optional auxiliary Whisper model, set `ULTRON_ENABLE_AUXILIARY_STT_MODEL=1` in the ULTRON user environment.
- The optional model size is selected through `ULTRON_WHISPER_MODEL` (`tiny`, `base` or `small`).

The default one-model installation therefore remains one local Brain Model.
