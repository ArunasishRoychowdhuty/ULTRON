"""Fast numpy/Pillow vision analyzer for 2D side-scrolling driving games (e.g., Hill Climb Racing).

Supports both persistent `--stdio` JSON-lines streaming (zero startup overhead per frame)
and single-shot `--image <path>` CLI invocation. Returns normalized [0..1] coordinates,
vehicle pitch, HUD fuel ratio, nearest fuel can, coins, terrain slope, and frame motion.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from typing import Any

import numpy as np
from PIL import Image


def load_frame_rgb(image_path: str, max_width: int = 320, max_height: int = 180) -> tuple[np.ndarray, int, int]:
    """Load BMP/PNG image cleanly and return downscaled float32 RGB array [H, W, 3] plus source dims."""
    with Image.open(image_path) as im:
        src_w, src_h = im.size
        rgb = im.convert("RGB")
        if src_w > max_width or src_h > max_height:
            scale = min(max_width / max(1, src_w), max_height / max(1, src_h))
            dst_w = max(64, int(round(src_w * scale)))
            dst_h = max(36, int(round(src_h * scale)))
            rgb = rgb.resize((dst_w, dst_h), Image.Resampling.BILINEAR)
        arr = np.asarray(rgb, dtype=np.float32) / 255.0
    return arr, int(src_w), int(src_h)


def rgb_to_hsv(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized RGB [0..1] -> (H [0..360), S [0..1], V [0..1])."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    delta = cmax - cmin

    h = np.zeros_like(cmax)
    nz = delta > 1e-6
    mask_r = nz & (cmax == r)
    mask_g = nz & (cmax == g) & (~mask_r)
    mask_b = nz & (~mask_r) & (~mask_g)

    h[mask_r] = (60.0 * (((g[mask_r] - b[mask_r]) / delta[mask_r]) % 6.0))
    h[mask_g] = (60.0 * (((b[mask_g] - r[mask_g]) / delta[mask_g]) + 2.0))
    h[mask_b] = (60.0 * (((r[mask_b] - g[mask_b]) / delta[mask_b]) + 4.0))
    h = np.mod(h, 360.0)

    s = np.where(cmax > 1e-6, delta / np.maximum(cmax, 1e-6), 0.0)
    return h, s, cmax


def _extract_components(mask: np.ndarray, min_pixels: int = 4, max_components: int = 24) -> list[dict[str, Any]]:
    """Lightweight BFS connected-components extractor on small 2D boolean grid."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    ys, xs = np.nonzero(mask)
    comps: list[dict[str, Any]] = []

    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if visited[sy, sx]:
            continue
        stack = [(sy, sx)]
        visited[sy, sx] = True
        pix_y: list[int] = []
        pix_x: list[int] = []
        while stack:
            cy, cx = stack.pop()
            pix_y.append(cy)
            pix_x.append(cx)
            for ny in range(max(0, cy - 1), min(h, cy + 2)):
                for nx in range(max(0, cx - 1), min(w, cx + 2)):
                    if not visited[ny, nx] and mask[ny, nx]:
                        visited[ny, nx] = True
                        stack.append((ny, nx))
        area = len(pix_x)
        if area < min_pixels:
            continue
        arr_x = np.asarray(pix_x, dtype=np.float32)
        arr_y = np.asarray(pix_y, dtype=np.float32)
        min_x, max_x = int(arr_x.min()), int(arr_x.max())
        min_y, max_y = int(arr_y.min()), int(arr_y.max())
        comps.append({
            "area": area,
            "cx": float(arr_x.mean()),
            "cy": float(arr_y.mean()),
            "minX": min_x,
            "maxX": max_x,
            "minY": min_y,
            "maxY": max_y,
            "width": max_x - min_x + 1,
            "height": max_y - min_y + 1,
            "xs": arr_x,
            "ys": arr_y,
        })

    comps.sort(key=lambda c: c["area"], reverse=True)
    return comps[:max_components]


def _red_mask(h: np.ndarray, s: np.ndarray, v: np.ndarray, s_min: float = 0.50, v_min: float = 0.38) -> np.ndarray:
    return (((h >= 338.0) | (h <= 18.0)) & (s >= s_min) & (v >= v_min))


def _gold_mask(h: np.ndarray, s: np.ndarray, v: np.ndarray) -> np.ndarray:
    return ((h >= 34.0) & (h <= 62.0) & (s >= 0.55) & (v >= 0.60))


def detect_fuel_gauge(h: np.ndarray, s: np.ndarray, v: np.ndarray) -> dict[str, Any]:
    """Inspect top-left HUD bar for filled fuel fraction and low-fuel warning."""
    gh, gw = h.shape
    y0, y1 = max(0, int(0.02 * gh)), min(gh, int(0.18 * gh))
    x0, x1 = max(0, int(0.02 * gw)), min(gw, int(0.32 * gw))
    if y1 <= y0 or x1 <= x0:
        return {"detected": False, "fuelRatio": None, "lowFuelWarning": False}

    sh, ss, sv = h[y0:y1, x0:x1], s[y0:y1, x0:x1], v[y0:y1, x0:x1]
    # Horizontal colored bar pixels (green/yellow/orange/red fill) vs dark empty bar frame
    filled = (((sh <= 150.0) | (sh >= 335.0)) & (ss >= 0.45) & (sv >= 0.35))
    dark_track = (sv <= 0.25)

    row_counts = filled.sum(axis=1)
    best_row = int(np.argmax(row_counts))
    if row_counts[best_row] < max(4, int(0.04 * gw)):
        return {"detected": False, "fuelRatio": None, "lowFuelWarning": False}

    # Combine narrow band +/-1 row around strongest bar row
    ry0, ry1 = max(0, best_row - 1), min(filled.shape[0], best_row + 2)
    bar_fill_cols = filled[ry0:ry1].any(axis=0)
    bar_track_cols = dark_track[ry0:ry1].any(axis=0) | bar_fill_cols

    track_xs = np.nonzero(bar_track_cols)[0]
    fill_xs = np.nonzero(bar_fill_cols)[0]
    if track_xs.size < 6 or fill_xs.size < 2:
        return {"detected": False, "fuelRatio": None, "lowFuelWarning": False}

    bar_left = int(fill_xs[0])
    bar_right = int(max(track_xs[-1], fill_xs[-1]))
    span = max(1, bar_right - bar_left + 1)
    filled_span = int(fill_xs[-1] - bar_left + 1)
    ratio = max(0.0, min(1.0, float(filled_span) / float(span)))

    fill_hues = sh[ry0:ry1][:, fill_xs]
    red_frac = float((((fill_hues >= 335.0) | (fill_hues <= 18.0))).mean()) if fill_hues.size else 0.0
    low_warn = bool(ratio < 0.25 or (ratio < 0.32 and red_frac > 0.65))
    return {
        "detected": True,
        "fuelRatio": round(ratio, 3),
        "lowFuelWarning": low_warn,
        "redFraction": round(red_frac, 3),
    }


def detect_vehicle(h: np.ndarray, s: np.ndarray, v: np.ndarray) -> dict[str, Any]:
    """Detect car chassis cluster in left-center playfield and estimate pitch angle via PCA."""
    gh, gw = h.shape
    y0, y1 = int(0.20 * gh), int(0.84 * gh)
    x0, x1 = int(0.08 * gw), int(0.50 * gw)

    red = _red_mask(h[y0:y1, x0:x1], s[y0:y1, x0:x1], v[y0:y1, x0:x1], s_min=0.45, v_min=0.35)
    comps = _extract_components(red, min_pixels=max(10, int(0.0005 * gh * gw)))
    if not comps:
        return {"detected": False, "x": None, "y": None, "pitchDeg": 0.0}

    # Prefer wide vehicle body (width >= height or largest central component)
    best = max(comps, key=lambda c: c["area"] * (1.25 if c["width"] >= c["height"] else 0.7))
    cx = (x0 + best["cx"]) / gw
    cy = (y0 + best["cy"]) / gh

    # PCA for chassis orientation (positive pitchDeg = nose/right end higher than tail/left end)
    xs = best["xs"] - best["xs"].mean()
    ys = best["ys"] - best["ys"].mean()
    cov_xx = float(np.mean(xs * xs))
    cov_yy = float(np.mean(ys * ys))
    cov_xy = float(np.mean(xs * ys))
    # First eigenvector of 2x2 symmetric matrix [[cov_xx, cov_xy], [cov_xy, cov_yy]]
    angle_img_rad = 0.5 * math.atan2(2.0 * cov_xy, cov_xx - cov_yy)
    # In image coords, y increases downwards -> nose up means dy/dx < 0 -> negate angle for pitch
    pitch_deg = -math.degrees(angle_img_rad)
    while pitch_deg > 90.0:
        pitch_deg -= 180.0
    while pitch_deg < -90.0:
        pitch_deg += 180.0

    return {
        "detected": True,
        "x": round(cx, 4),
        "y": round(cy, 4),
        "pitchDeg": round(pitch_deg, 2),
        "box": {
            "left": round((x0 + best["minX"]) / gw, 4),
            "top": round((y0 + best["minY"]) / gh, 4),
            "right": round((x0 + best["maxX"]) / gw, 4),
            "bottom": round((y0 + best["maxY"]) / gh, 4),
        },
        "areaPx": int(best["area"]),
    }


def detect_terrain_profile(h: np.ndarray, s: np.ndarray, v: np.ndarray, car: dict[str, Any]) -> dict[str, Any]:
    """Estimate ground horizon height profile y(x) and ahead slope (positive = uphill)."""
    gh, gw = h.shape
    y0, y1 = int(0.24 * gh), int(0.90 * gh)
    sub_h = h[y0:y1, :]
    sub_s = s[y0:y1, :]
    sub_v = v[y0:y1, :]

    # Ground surface is typically earthy/green/brown/dark rock (excludes bright cyan/blue sky and small pickups)
    sky_like = ((sub_h >= 165.0) & (sub_h <= 255.0) & (sub_v >= 0.45)) | ((sub_s < 0.25) & (sub_v >= 0.72))
    ground_like = (~sky_like) & (
        ((sub_h >= 18.0) & (sub_h <= 155.0) & (sub_s >= 0.18) & (sub_v <= 0.85))
        | ((sub_v <= 0.34) & (sub_s <= 0.65))
    )

    # Mask out detected vehicle box so chassis does not distort ground boundary
    if car.get("detected") and car.get("box"):
        b = car["box"]
        bx0 = max(0, int(b["left"] * gw) - 2)
        bx1 = min(gw, int(b["right"] * gw) + 2)
        by0 = max(0, int(b["top"] * gh) - y0 - 2)
        by1 = min(y1 - y0, int(b["bottom"] * gh) - y0 + 2)
        if bx1 > bx0 and by1 > by0:
            ground_like[by0:by1, bx0:bx1] = False

    # Find top row of contiguous ground support per column (require >= 6 ground pixels in lower 12px window)
    kernel_check = np.cumsum(ground_like.astype(np.int32), axis=0)
    surf_y_norm = np.full(gw, np.nan, dtype=np.float32)
    h_sub = ground_like.shape[0]
    for x in range(int(0.05 * gw), int(0.95 * gw)):
        col = ground_like[:, x]
        cs = kernel_check[:, x]
        for y in range(0, h_sub - 6):
            below_count = cs[min(h_sub - 1, y + 7)] - (cs[y - 1] if y > 0 else 0)
            if col[y] and below_count >= 5:
                surf_y_norm[x] = float(y0 + y) / gh
                break

    car_x = float(car["x"]) if car.get("detected") and car.get("x") is not None else 0.26
    x_start = max(int(0.05 * gw), int((car_x + 0.04) * gw))
    x_end = min(int(0.94 * gw), int((car_x + 0.42) * gw))

    valid_xs: list[float] = []
    valid_ys: list[float] = []
    for x in range(x_start, x_end):
        yv = surf_y_norm[x]
        if not math.isnan(float(yv)):
            valid_xs.append(float(x) / gw)
            valid_ys.append(float(yv))

    slope_deg = 0.0
    if len(valid_xs) >= 8:
        ax = np.asarray(valid_xs, dtype=np.float32)
        ay = np.asarray(valid_ys, dtype=np.float32)
        vx = ax - ax.mean()
        vy = ay - ay.mean()
        denom = float(np.sum(vx * vx))
        if denom > 1e-8:
            # y increases downward: negative dy/dx means ground rises ahead (uphill) -> negate
            dy_dx = float(np.sum(vx * vy)) / denom
            slope_deg = math.degrees(math.atan(-dy_dx))

    # Ground clearance directly under car bottom
    clearance = None
    terrain_under_car = None
    if car.get("detected") and car.get("box"):
        ux0 = max(0, int((car_x - 0.04) * gw))
        ux1 = min(gw, int((car_x + 0.04) * gw) + 1)
        slice_y = surf_y_norm[ux0:ux1]
        finite_y = slice_y[~np.isnan(slice_y)]
        if finite_y.size > 0:
            terrain_under_car = round(float(np.median(finite_y)), 4)
            clearance = round(float(terrain_under_car - car["box"]["bottom"]), 4)

    return {
        "detected": len(valid_xs) >= 8,
        "slopeDeg": round(slope_deg, 2),
        "terrainUnderCarY": terrain_under_car,
        "groundClearance": clearance,
        "airborne": bool(clearance is not None and clearance > 0.045),
    }


def detect_pickups(h: np.ndarray, s: np.ndarray, v: np.ndarray, car: dict[str, Any]) -> dict[str, Any]:
    """Detect upcoming red fuel cans and gold coins outside HUD and vehicle bounds."""
    gh, gw = h.shape
    y0, y1 = int(0.18 * gh), int(0.84 * gh)
    x0, x1 = int(0.08 * gw), int(0.95 * gw)

    sh = h[y0:y1, x0:x1]
    ss = s[y0:y1, x0:x1]
    sv = v[y0:y1, x0:x1]

    red = _red_mask(sh, ss, sv, s_min=0.58, v_min=0.45)
    gold = _gold_mask(sh, ss, sv)

    # Exclude car bounding box padded slightly so car red paint isn't misread as a fuel can
    if car.get("detected") and car.get("box"):
        b = car["box"]
        bx0 = max(0, int(b["left"] * gw) - x0 - 4)
        bx1 = min(x1 - x0, int(b["right"] * gw) - x0 + 4)
        by0 = max(0, int(b["top"] * gh) - y0 - 4)
        by1 = min(y1 - y0, int(b["bottom"] * gh) - y0 + 4)
        if bx1 > bx0 and by1 > by0:
            red[by0:by1, bx0:bx1] = False
            gold[by0:by1, bx0:bx1] = False

    car_x = float(car["x"]) if car.get("detected") and car.get("x") is not None else 0.25

    fuel_cans: list[dict[str, Any]] = []
    for c in _extract_components(red, min_pixels=6, max_components=12):
        nx = (x0 + c["cx"]) / gw
        ny = (y0 + c["cy"]) / gh
        aspect = c["height"] / max(1.0, float(c["width"]))
        if aspect >= 0.7 and nx > car_x - 0.02:
            fuel_cans.append({"x": round(nx, 4), "y": round(ny, 4), "ahead": round(nx - car_x, 4), "areaPx": int(c["area"])})
    fuel_cans.sort(key=lambda it: abs(it["ahead"]))

    coins: list[dict[str, Any]] = []
    for c in _extract_components(gold, min_pixels=4, max_components=20):
        nx = (x0 + c["cx"]) / gw
        ny = (y0 + c["cy"]) / gh
        aspect = max(c["width"], c["height"]) / max(1.0, float(min(c["width"], c["height"])))
        if aspect <= 1.9 and nx > car_x - 0.02:
            coins.append({"x": round(nx, 4), "y": round(ny, 4), "ahead": round(nx - car_x, 4), "areaPx": int(c["area"])})
    coins.sort(key=lambda it: abs(it["ahead"]))

    return {
        "fuelCans": fuel_cans[:6],
        "nearestFuelCan": fuel_cans[0] if fuel_cans else None,
        "coins": coins[:10],
        "nearestCoin": coins[0] if coins else None,
    }


def detect_game_state(rgb: np.ndarray, car: dict[str, Any], fuel: dict[str, Any], terrain: dict[str, Any]) -> dict[str, Any]:
    """Classify frame usability (playing vs blank vs menu/overlay)."""
    mean_luma = float(np.mean(0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]))
    std_luma = float(np.std(rgb))
    if mean_luma < 0.015 or std_luma < 0.015:
        return {"gameState": "blank", "confidenceOk": False, "meanLuma": round(mean_luma, 4)}

    signals = int(bool(car.get("detected"))) + int(bool(fuel.get("detected"))) + int(bool(terrain.get("detected")))
    playing = bool(signals >= 2 or (car.get("detected") and terrain.get("detected")))
    return {
        "gameState": "playing" if playing else "menu_or_overlay",
        "confidenceOk": playing,
        "signalsDetected": signals,
        "meanLuma": round(mean_luma, 4),
    }


def compute_motion_feedback(prev_gray: np.ndarray | None, cur_gray: np.ndarray) -> dict[str, Any]:
    """Estimate horizontal camera/world scroll between consecutive frames cleanly via fast 1D/band lag search."""
    if prev_gray is None or prev_gray.shape != cur_gray.shape:
        return {"hasPrevFrame": False, "frameDiff": 0.0, "forwardProgressPx": 0.0}

    frame_diff = float(np.mean(np.abs(cur_gray - prev_gray)))
    gh, gw = cur_gray.shape
    y0, y1 = int(0.45 * gh), int(0.82 * gh)
    x0, x1 = int(0.20 * gw), int(0.80 * gw)
    band_prev = prev_gray[y0:y1, x0:x1]
    band_cur = cur_gray[y0:y1, x0:x1]

    # When vehicle moves forward (right), world terrain shifts left: cur[x] matches prev[x + shift]
    best_shift = 0
    best_err = float(np.mean(np.abs(band_cur - band_prev)))
    bw = band_cur.shape[1]
    for shift in range(-12, 19):
        if shift == 0:
            continue
        if shift > 0:
            a = band_cur[:, : bw - shift]
            b = band_prev[:, shift:]
        else:
            s = -shift
            a = band_cur[:, s:]
            b = band_prev[:, : bw - s]
        err = float(np.mean(np.abs(a - b)))
        if err + 0.002 < best_err:
            best_err = err
            best_shift = shift

    return {
        "hasPrevFrame": True,
        "frameDiff": round(frame_diff, 4),
        "forwardProgressPx": float(best_shift),
    }


def analyze_frame(image_path: str, prev_gray: np.ndarray | None = None) -> tuple[dict[str, Any], np.ndarray]:
    """Run full vectorized gameplay analysis on one image and return (payload, cur_gray)."""
    t0 = time.perf_counter()
    rgb, src_w, src_h = load_frame_rgb(image_path)
    h, s, v = rgb_to_hsv(rgb)
    gray = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]

    fuel = detect_fuel_gauge(h, s, v)
    car = detect_vehicle(h, s, v)
    terrain = detect_terrain_profile(h, s, v, car)
    pickups = detect_pickups(h, s, v, car)
    state = detect_game_state(rgb, car, fuel, terrain)
    motion = compute_motion_feedback(prev_gray, gray)

    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    payload = {
        "ok": True,
        "imagePath": os.path.abspath(image_path),
        "sourceSize": {"width": src_w, "height": src_h},
        "analysisSize": {"width": int(rgb.shape[1]), "height": int(rgb.shape[0])},
        "latencyMs": latency_ms,
        **state,
        "car": car,
        "fuel": fuel,
        "terrain": terrain,
        **pickups,
        "motion": motion,
    }
    return payload, gray


def run_stdio_loop() -> int:
    """Persistent JSON-lines daemon reading {cmd:'analyze'|'reset', imagePath:...}."""
    prev_gray: np.ndarray | None = None
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            cmd = str(req.get("cmd", "analyze")).lower()
            if cmd == "ping":
                print(json.dumps({"ok": True, "ready": True}), flush=True)
                continue
            if cmd == "reset":
                prev_gray = None
                print(json.dumps({"ok": True, "reset": True}), flush=True)
                continue
            image_path = str(req.get("imagePath", "")).strip()
            if req.get("resetTracker"):
                prev_gray = None
            if not image_path or not os.path.isfile(image_path):
                print(json.dumps({"ok": False, "error": "image_not_found", "imagePath": image_path}), flush=True)
                continue
            res, prev_gray = analyze_frame(image_path, prev_gray)
            print(json.dumps(res, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}), flush=True)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="ULTRON fast 2D driving game vision analyzer")
    parser.add_argument("--image", default="", help="Single frame image path to analyze")
    parser.add_argument("--stdio", action="store_true", help="Run persistent JSON-lines vision daemon")
    args = parser.parse_args()

    if args.stdio:
        return run_stdio_loop()
    if not args.image:
        print(json.dumps({"ok": False, "error": "Provide --image <path> or --stdio"}))
        return 2
    if not os.path.isfile(args.image):
        print(json.dumps({"ok": False, "error": "image_not_found", "imagePath": args.image}))
        return 3
    payload, _ = analyze_frame(args.image)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
