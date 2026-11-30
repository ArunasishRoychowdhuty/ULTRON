"""ULTRON Mirage vision adapter. Loads Cactus Mirage lazily; never starts on import."""
from __future__ import annotations
import argparse, json, os, sys, time

def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--image", required=True)
    p.add_argument("--sections", default="objects,text")
    p.add_argument("--max-objects", type=int, default=24)
    args = p.parse_args()
    image = os.path.abspath(args.image)
    if not os.path.isfile(image):
        print(json.dumps({"ok": False, "error": "image_not_found"}))
        return 2
    started = time.perf_counter()
    try:
        import cactus
        vision = cactus.Mirage()
        result = vision.describe(
            image,
            sections=[s.strip() for s in args.sections.split(",") if s.strip()],
            max_objects=max(1, min(args.max_objects, 64)),
            max_text_lines=80,
            max_tokens=256,
        )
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

