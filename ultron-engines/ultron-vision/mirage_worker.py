"""ULTRON Mirage vision adapter. Loads Cactus Mirage lazily; never starts on import."""
from __future__ import annotations
import argparse, json, os, sys, time

def _find_cached_mirage_weights() -> str | None:
    """Return local cached mirage.cact path if already present to skip slow online Hub checks."""
    cache_dir = os.path.join(os.path.expanduser("~"), ".cache", "cactus", "models", "mirage")
    if not os.path.isdir(cache_dir):
        return None
    for root, _, files in os.walk(cache_dir):
        for fname in files:
            if fname.endswith(".cact"):
                full = os.path.join(root, fname)
                if os.path.getsize(full) > 1_000_000:
                    return full
    return None

def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--image", required=True)
    # Mirage is deliberately restricted to object detection. UI text is read
    # through Windows UI Automation, never through this vision model.
    p.add_argument("--max-objects", type=int, default=24)
    args = p.parse_args()
    image = os.path.abspath(args.image)
    if not os.path.isfile(image):
        print(json.dumps({"ok": False, "error": "image_not_found"}))
        return 2
    # The default ULTRON deployment is a single-local-Brain deployment.
    # Mirage is an auxiliary model and must never download itself implicitly.
    if os.environ.get("ULTRON_ENABLE_AUXILIARY_VISION_MODEL") != "1":
        print(json.dumps({"ok": False, "error": "auxiliary_vision_model_disabled", "detail": "Use the configured Brain Model/UI Automation path, or explicitly enable the optional Mirage model."}))
        return 5

    cached_weights = _find_cached_mirage_weights()
    if not cached_weights and os.environ.get("ULTRON_ALLOW_AUXILIARY_MODEL_DOWNLOAD") != "1":
        print(json.dumps({"ok": False, "error": "auxiliary_vision_model_not_cached", "detail": "No cached Mirage weights found. A separate model download requires explicit ULTRON_ALLOW_AUXILIARY_MODEL_DOWNLOAD=1."}))
        return 6

    started = time.perf_counter()
    try:
        cached_weights = _find_cached_mirage_weights()
        if cached_weights:
            os.environ.setdefault("HF_HUB_OFFLINE", "1")
        import cactus
        vision = cactus.Mirage(weights=cached_weights) if cached_weights else cactus.Mirage()
        raw_result = vision.describe(
            image,
            sections=["objects"],
            max_objects=max(1, min(args.max_objects, 64)),
            max_tokens=256,
        )
        # Return only object detections; discard any accidental text/scene fields.
        if isinstance(raw_result, dict):
            detections = raw_result.get("objects", [])
        elif isinstance(raw_result, list):
            detections = raw_result
        else:
            detections = []
        result = {"objects": detections}
        print(json.dumps({
            "ok": True,
            "engine": "cactus-mirage",
            "image": image,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "result": result,
        }, ensure_ascii=False, default=str))
        return 0
    except ImportError as exc:
        print(json.dumps({"ok": False, "error": "cactus_compute_not_installed", "detail": str(exc)}))
        return 3
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "mirage_inference_failed", "detail": str(exc)}))
        return 4

if __name__ == "__main__":
    raise SystemExit(main())

