# ULTRON Mirage Vision Integration

This adapter adds optional local visual perception using Cactus Compute's Mirage model.
It does not replace Windows UI Automation (UIA), the C++ native engine, or the configured text model.

## Single-Brain deployment policy

The default ULTRON deployment uses one local Brain Model. Mirage is a separate auxiliary vision model and is **disabled by default**. It must not download itself when ULTRON first inspects a screen.

- The Brain Model and Windows UI Automation remain the default perception path.
- Mirage can be used only when `ULTRON_ENABLE_AUXILIARY_VISION_MODEL=1` is explicitly set.
- If Mirage weights are not already cached, a download additionally requires `ULTRON_ALLOW_AUXILIARY_MODEL_DOWNLOAD=1`.
- Without those flags, the worker returns an explicit disabled/not-cached status and does not contact a model hub.

## Install (inside the existing ULTRON virtual environment)

```powershell
.\.venv\Scripts\python.exe -m pip install -r ultron-engines\ultron-vision\requirements.txt
```

The first inference may download/cache the Mirage runtime and model. Inference is local after setup.
Do not run installation/inference while the machine is critically low on RAM or disk.

## Node usage

```js
import { analyzeDesktopWithMirage, getMirageStatus } from "./ultron-core/ultron-desktop/mirage-client.mjs";
console.log(getMirageStatus());
const observation = await analyzeDesktopWithMirage();
console.log(JSON.stringify(observation));
```

Mirage output is an observation, never an authorization. ULTRON must validate targets with UIA/native window inventory and retain existing approval, kill-switch and input-lock checks before any action.

## Limitations

- Cactus reports a ~22 MB 2-bit deployment model; runtime memory and latency are larger than the weight file.
- Mirage OCR text support must be validated for the screen's language; do not assume Bengali OCR.
- If native screen capture fails (e.g. locked/non-interactive desktop or DXGI access denied), this adapter returns a capture-stage error.
- Keep screenshots in local storage; do not send them to cloud services automatically.
