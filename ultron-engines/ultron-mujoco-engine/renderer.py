"""
ULTRON MuJoCo Offscreen Renderer
=================================
Headless RGB, metric-depth, and semantic-segmentation rendering via
``mujoco.Renderer`` (Classic OpenGL / GLFW backend on Windows).

Usage
-----
Build a model with :func:`build_scene_spec`, compile it, then render:

>>> spec = build_scene_spec(offwidth=640, offheight=480)
>>> model = spec.compile()
>>> data = mujoco.MjData(model)
>>> mujoco.mj_forward(model, data)
>>> with mujoco.Renderer(model, height=480, width=640) as renderer:
...     frames = render_all_modes(renderer, data, camera='overhead')

Windows note
------------
On Windows the default OpenGL backend is GLFW (via the bundled ``glfw``
package). ``MUJOCO_GL`` must NOT be set to ``egl`` or ``osmesa`` on Windows —
those are Linux-only backends. Leave the environment variable unset (or set it
to ``wgl`` / ``glfw``) and ``mujoco`` will use GLFW automatically.

Design rules followed (from ``ultron-skills/rendering/SKILL.md``)
-----------------------------------------------------------
* Always use ``with mujoco.Renderer(...) as renderer:`` — never raw
  ``Renderer()`` without a context manager or ``close()`` call.
* Set ``offwidth`` / ``offheight`` through a **single** ``<visual>`` block
  (via ``spec.visual.global_.offwidth/offheight``) before ``spec.compile()``.
* Call ``renderer.render().copy()`` when storing frames outside the loop
  (the returned array is an internal buffer view that is reused on the next
  render call).
* Camera types: free (``mjCAMERA_FREE``), fixed (``mjCAMERA_FIXED``), and
  tracking (``mjCAMERA_TRACKING``) are all demonstrated.
"""
from __future__ import annotations

import os
import platform
import struct
import zlib
from pathlib import Path
from typing import Optional

# ---------------------------------------------------------------------------
# Windows OpenGL backend check (must run before importing mujoco)
# ---------------------------------------------------------------------------

_SYSTEM = platform.system()
_MUJOCO_GL = os.environ.get("MUJOCO_GL", "").lower().strip()

# On Windows only glfw/wgl are valid; egl/osmesa are Linux-only.
_WINDOWS_INVALID_BACKENDS = {"egl", "osmesa", "glx"}
if _SYSTEM == "Windows" and _MUJOCO_GL in _WINDOWS_INVALID_BACKENDS:
    raise EnvironmentError(
        f"MUJOCO_GL={_MUJOCO_GL!r} is not supported on Windows. "
        "Remove MUJOCO_GL from the environment (defaults to GLFW) "
        "or set it to 'wgl' or 'glfw'."
    )

import mujoco
import numpy as np


# ---------------------------------------------------------------------------
# Scene / model construction helpers
# ---------------------------------------------------------------------------


def build_scene_spec(
    offwidth: int = 640,
    offheight: int = 480,
    cam_name: str = "overhead",
) -> mujoco.MjSpec:
    """
    Build a minimal demo scene using MjSpec with a single ``<visual>`` block.

    The scene contains:
    * A ground plane (group 0)
    * A red box (group 0)
    * A green sphere (group 1)
    * A fixed overhead camera
    * A site on the box body for tracking-camera tests

    Parameters
    ----------
    offwidth:
        Offscreen framebuffer width in pixels.  Must be >= the width passed to
        ``mujoco.Renderer``.
    offheight:
        Offscreen framebuffer height in pixels.  Must be >= the height passed to
        ``mujoco.Renderer``.
    cam_name:
        Name of the fixed overhead camera embedded in the spec.

    Returns
    -------
    mujoco.MjSpec
        Compiled-ready spec; call ``spec.compile()`` to get ``MjModel``.
    """
    if offwidth <= 0 or offheight <= 0:
        raise ValueError(
            f"Framebuffer dimensions must be positive integers, got "
            f"offwidth={offwidth}, offheight={offheight}"
        )

    spec = mujoco.MjSpec()

    # ---- single <visual> block: sets offscreen buffer dimensions -------------
    spec.visual.global_.offwidth = offwidth
    spec.visual.global_.offheight = offheight

    # ---- worldbody elements -------------------------------------------------
    worldbody = spec.worldbody

    # Ground plane (geom group 0, default)
    worldbody.add_geom(
        name="ground",
        type=mujoco.mjtGeom.mjGEOM_PLANE,
        size=[5.0, 5.0, 0.1],
        rgba=[0.8, 0.8, 0.8, 1.0],
        group=0,
    )

    # Red box body (group 0)
    box_body = worldbody.add_body(name="box_body", pos=[0.0, 0.0, 0.25])
    box_body.add_geom(
        name="box_geom",
        type=mujoco.mjtGeom.mjGEOM_BOX,
        size=[0.2, 0.2, 0.25],
        rgba=[0.8, 0.1, 0.1, 1.0],
        group=0,
    )
    # Site for tracking-camera target
    box_body.add_site(name="box_site", pos=[0.0, 0.0, 0.0])

    # Green sphere body (group 1)
    sphere_body = worldbody.add_body(name="sphere_body", pos=[0.5, 0.3, 0.1])
    sphere_body.add_geom(
        name="sphere_geom",
        type=mujoco.mjtGeom.mjGEOM_SPHERE,
        size=[0.1],
        rgba=[0.1, 0.8, 0.1, 1.0],
        group=1,
    )

    # Fixed overhead camera looking down at ground (-Z)
    worldbody.add_camera(
        name=cam_name,
        pos=[0.0, 0.0, 3.0],
        xyaxes=[1.0, 0.0, 0.0, 0.0, 1.0, 0.0],  # camera -Z points down world -Z
        fovy=60.0,
    )

    # Side camera for tracking tests
    worldbody.add_camera(
        name="side_cam",
        pos=[0.0, -2.0, 1.0],
        xyaxes=[1.0, 0.0, 0.0, 0.0, 0.447, 0.894],
        fovy=50.0,
    )

    return spec


# ---------------------------------------------------------------------------
# Camera helpers
# ---------------------------------------------------------------------------


def make_free_camera(
    lookat: tuple[float, float, float] = (0.0, 0.0, 0.25),
    distance: float = 2.5,
    azimuth: float = 90.0,
    elevation: float = -30.0,
) -> mujoco.MjvCamera:
    """
    Create a :class:`mujoco.MjvCamera` in ``mjCAMERA_FREE`` mode (orbital).

    Parameters
    ----------
    lookat:
        3-D point to orbit around.
    distance:
        Camera distance from the lookat point (metres).
    azimuth:
        Camera azimuth in degrees.
    elevation:
        Camera elevation in degrees (negative = looking down).
    """
    cam = mujoco.MjvCamera()
    cam.type = mujoco.mjtCamera.mjCAMERA_FREE
    cam.lookat[:] = lookat
    cam.distance = distance
    cam.azimuth = azimuth
    cam.elevation = elevation
    return cam


def make_fixed_camera(model: mujoco.MjModel, name: str) -> mujoco.MjvCamera:
    """
    Create an :class:`mujoco.MjvCamera` pointing at a named camera in the model.

    Parameters
    ----------
    model:
        Compiled MjModel containing the camera.
    name:
        Name of the camera as declared in the MJCF / MjSpec.
    """
    cam = mujoco.MjvCamera()
    cam.type = mujoco.mjtCamera.mjCAMERA_FIXED
    cam_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_CAMERA.value, name)
    if cam_id == -1:
        raise ValueError(f"Camera '{name}' not found in model.")
    cam.fixedcamid = cam_id
    return cam


def make_tracking_camera(
    model: mujoco.MjModel,
    body_name: str,
    distance: float = 2.0,
    azimuth: float = 0.0,
    elevation: float = -20.0,
) -> mujoco.MjvCamera:
    """
    Create an :class:`mujoco.MjvCamera` in ``mjCAMERA_TRACKING`` mode.

    The camera follows the named body during simulation.

    Parameters
    ----------
    model:
        Compiled MjModel.
    body_name:
        Name of the body to track.
    distance:
        Follow distance in metres.
    azimuth:
        Initial azimuth in degrees.
    elevation:
        Initial elevation in degrees.
    """
    cam = mujoco.MjvCamera()
    cam.type = mujoco.mjtCamera.mjCAMERA_TRACKING
    body_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY.value, body_name)
    if body_id == -1:
        raise ValueError(f"Body '{body_name}' not found in model.")
    cam.trackbodyid = body_id
    cam.distance = distance
    cam.azimuth = azimuth
    cam.elevation = elevation
    return cam


# ---------------------------------------------------------------------------
# MjvOption helpers
# ---------------------------------------------------------------------------


def default_scene_option(
    visible_groups: tuple[int, ...] = (0, 1),
) -> mujoco.MjvOption:
    """
    Create an :class:`mujoco.MjvOption` with selected geom groups visible.

    Parameters
    ----------
    visible_groups:
        Indices into ``opt.geomgroup`` that should be enabled.  All other groups
        are hidden.
    """
    opt = mujoco.MjvOption()
    opt.geomgroup[:] = False  # hide all groups first
    for g in visible_groups:
        opt.geomgroup[g] = True
    return opt


# ---------------------------------------------------------------------------
# Core rendering helpers
# ---------------------------------------------------------------------------


def render_rgb(
    renderer: mujoco.Renderer,
    data: mujoco.MjData,
    *,
    camera: str | int | mujoco.MjvCamera = "overhead",
    scene_option: Optional[mujoco.MjvOption] = None,
) -> np.ndarray:
    """
    Render an RGB frame and return a **copy** of shape ``(H, W, 3)`` uint8.

    Uses ``renderer.render().copy()`` to avoid buffer-reuse issues when storing
    frames from multiple calls.
    """
    try:
        renderer.disable_depth_rendering()
        renderer.disable_segmentation_rendering()
        renderer.update_scene(data, camera=camera, scene_option=scene_option)
        return renderer.render().copy()
    finally:
        renderer.disable_depth_rendering()
        renderer.disable_segmentation_rendering()


def render_depth(
    renderer: mujoco.Renderer,
    data: mujoco.MjData,
    *,
    camera: str | int | mujoco.MjvCamera = "overhead",
    scene_option: Optional[mujoco.MjvOption] = None,
) -> np.ndarray:
    """
    Render a **metric depth** map and return a copy of shape ``(H, W)`` float32.

    Values are distances in metres from the camera focal point.
    """
    try:
        renderer.disable_segmentation_rendering()
        renderer.enable_depth_rendering()
        renderer.update_scene(data, camera=camera, scene_option=scene_option)
        return renderer.render().copy()
    finally:
        renderer.disable_depth_rendering()


def render_segmentation(
    renderer: mujoco.Renderer,
    data: mujoco.MjData,
    *,
    camera: str | int | mujoco.MjvCamera = "overhead",
    scene_option: Optional[mujoco.MjvOption] = None,
) -> np.ndarray:
    """
    Render a semantic segmentation mask and return a copy of shape ``(H, W, 2)``
    int32.

    * ``seg[:, :, 0]`` — object ID (``-1`` for background)
    * ``seg[:, :, 1]`` — object type as :class:`mujoco.mjtObj` enum value
      (e.g. ``mujoco.mjtObj.mjOBJ_GEOM``, or ``-1`` for background)
    """
    try:
        renderer.disable_depth_rendering()
        renderer.enable_segmentation_rendering()
        renderer.update_scene(data, camera=camera, scene_option=scene_option)
        return renderer.render().copy()
    finally:
        renderer.disable_segmentation_rendering()


def render_all_modes(
    renderer: mujoco.Renderer,
    data: mujoco.MjData,
    *,
    camera: str | int | mujoco.MjvCamera = "overhead",
    scene_option: Optional[mujoco.MjvOption] = None,
) -> dict[str, np.ndarray]:
    """
    Render all three modes (RGB, depth, segmentation) in one call.

    Returns
    -------
    dict with keys ``"rgb"``, ``"depth"``, ``"segmentation"``.
    Each value is a NumPy array with ``.copy()`` already called.
    """
    return {
        "rgb": render_rgb(renderer, data, camera=camera, scene_option=scene_option),
        "depth": render_depth(renderer, data, camera=camera, scene_option=scene_option),
        "segmentation": render_segmentation(
            renderer, data, camera=camera, scene_option=scene_option
        ),
    }


# ---------------------------------------------------------------------------
# Frame output helpers (PNG and PPM)
# ---------------------------------------------------------------------------


def _make_png_bytes(rgb: np.ndarray) -> bytes:
    """
    Encode an ``(H, W, 3)`` uint8 array as a minimal PNG byte string.

    Uses only the standard library (zlib) — no Pillow dependency required for
    basic test output verification.
    """
    if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.dtype != np.uint8:
        raise ValueError(f"Expected (H, W, 3) uint8, got {rgb.shape} {rgb.dtype}")
    h, w = rgb.shape[:2]

    def png_chunk(tag: bytes, data: bytes) -> bytes:
        length = struct.pack(">I", len(data))
        payload = tag + data
        crc = struct.pack(">I", zlib.crc32(payload) & 0xFFFFFFFF)
        return length + payload + crc

    # PNG signature
    sig = b"\x89PNG\r\n\x1a\n"
    # IHDR
    ihdr_data = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    ihdr = png_chunk(b"IHDR", ihdr_data)
    # IDAT: filter byte 0 (None) prepended to each row
    raw_rows = np.hstack([np.zeros((h, 1), dtype=np.uint8), rgb.reshape(h, w * 3)]).tobytes()
    compressed = zlib.compress(raw_rows, level=1)
    idat = png_chunk(b"IDAT", compressed)
    # IEND
    iend = png_chunk(b"IEND", b"")
    return sig + ihdr + idat + iend


def save_rgb_png(rgb: np.ndarray, path: str | Path) -> Path:
    """
    Save an ``(H, W, 3)`` uint8 RGB array as a PNG file.

    Parameters
    ----------
    rgb:
        Frame array — must have shape ``(H, W, 3)`` and dtype ``uint8``.
    path:
        Destination file path.  Parent directories are created automatically.

    Returns
    -------
    pathlib.Path
        Absolute path to the written file.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_make_png_bytes(rgb))
    return path.resolve()


def save_rgb_ppm(rgb: np.ndarray, path: str | Path) -> Path:
    """
    Save an ``(H, W, 3)`` uint8 RGB array as a binary PPM (P6) file.

    PPM is a simple format with no dependency requirements, useful for quick
    visual inspection with any image viewer.

    Parameters
    ----------
    rgb:
        Frame array — must have shape ``(H, W, 3)`` and dtype ``uint8``.
    path:
        Destination file path.  Parent directories are created automatically.

    Returns
    -------
    pathlib.Path
        Absolute path to the written file.
    """
    if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.dtype != np.uint8:
        raise ValueError(f"Expected (H, W, 3) uint8, got {rgb.shape} {rgb.dtype}")
    h, w = rgb.shape[:2]
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = f"P6\n{w} {h}\n255\n".encode()
    path.write_bytes(header + rgb.tobytes())
    return path.resolve()


def verify_png_file(path: str | Path) -> dict:
    """
    Verify that *path* is a well-formed PNG and return basic metadata.

    Checks the magic signature, parses all chunks, validates IHDR length
    and image dimensions, verifies CRC for each chunk, and ensures both
    IDAT and IEND chunks are present.

    Returns
    -------
    dict with keys ``"width"``, ``"height"``, ``"bit_depth"``, ``"color_type"``,
    ``"n_chunks"`` (number of chunks), and ``"size_bytes"``.

    Raises
    ------
    ValueError
        If the file is not a valid PNG, is truncated, has bad CRC, or is missing
        required chunks.
    """
    path = Path(path)
    data = path.read_bytes()
    if len(data) < 8 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path}: not a PNG file (bad magic bytes)")
    pos = 8
    n_chunks = 0
    width = height = bit_depth = color_type = None
    has_idat = False
    has_iend = False
    while pos < len(data):
        if pos + 12 > len(data):  # Need at least length(4) + tag(4) + crc(4)
            raise ValueError(f"{path}: truncated PNG chunk at byte {pos}")
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        tag = data[pos + 4 : pos + 8]
        if pos + 12 + length > len(data):
            raise ValueError(
                f"{path}: truncated PNG chunk data for {tag!r} at byte {pos}"
            )
        chunk_data = data[pos + 8 : pos + 8 + length]
        crc_stored = struct.unpack(">I", data[pos + 8 + length : pos + 12 + length])[0]
        crc_calc = zlib.crc32(tag + chunk_data) & 0xFFFFFFFF
        if crc_stored != crc_calc:
            raise ValueError(
                f"{path}: CRC mismatch in chunk {tag!r} at byte {pos}"
            )
        if tag == b"IHDR":
            if length < 13:
                raise ValueError(
                    f"{path}: IHDR chunk too short ({length} bytes < 13)"
                )
            width, height = struct.unpack(">II", chunk_data[:8])
            if width <= 0 or height <= 0:
                raise ValueError(
                    f"{path}: invalid image dimensions in IHDR ({width}x{height})"
                )
            bit_depth, color_type = chunk_data[8], chunk_data[9]
        elif tag == b"IDAT":
            has_idat = True
        elif tag == b"IEND":
            has_iend = True
            n_chunks += 1
            pos += 12 + length
            break
        n_chunks += 1
        pos += 12 + length

    if width is None:
        raise ValueError(f"{path}: no IHDR chunk found")
    if not has_idat:
        raise ValueError(f"{path}: missing IDAT chunk")
    if not has_iend:
        raise ValueError(f"{path}: missing IEND chunk")
    return {
        "width": width,
        "height": height,
        "bit_depth": bit_depth,
        "color_type": color_type,
        "n_chunks": n_chunks,
        "size_bytes": len(data),
    }


def verify_ppm_file(path: str | Path) -> dict:
    """
    Verify that *path* is a valid binary PPM (P6) file and return metadata.

    Returns
    -------
    dict with keys ``"width"``, ``"height"``, ``"maxval"``, ``"size_bytes"``.

    Raises
    ------
    ValueError
        If the file is not a valid P6 PPM, has a truncated/malformed header,
        or has pixel data size mismatch.
    """
    path = Path(path)
    raw = path.read_bytes()
    if len(raw) < 3 or not raw.startswith(b"P6"):
        raise ValueError(f"{path}: not a P6 PPM file")
    tokens: list[str] = []
    i = 2
    total = len(raw)
    while len(tokens) < 3 and i < total:
        # skip whitespace
        while i < total and chr(raw[i]) in " \t\r\n":
            i += 1
        # skip comments
        if i < total and raw[i] == ord("#"):
            while i < total and raw[i] != ord("\n"):
                i += 1
            continue
        if i >= total:
            break
        # read token
        start = i
        while i < total and chr(raw[i]) not in " \t\r\n":
            i += 1
        tok = raw[start:i].decode("latin1")
        if not tok:
            break
        tokens.append(tok)

    if len(tokens) < 3:
        raise ValueError(f"{path}: PPM header truncated")

    try:
        width = int(tokens[0])
        height = int(tokens[1])
        maxval = int(tokens[2])
    except ValueError as exc:
        raise ValueError(f"{path}: PPM header invalid integers: {tokens}") from exc

    if width <= 0 or height <= 0 or maxval <= 0 or maxval > 65535:
        raise ValueError(
            f"{path}: invalid PPM dimensions/maxval: {width}x{height}, maxval={maxval}"
        )

    # Next single whitespace delimiter before pixel data
    if i >= total:
        raise ValueError(f"{path}: PPM header truncated before pixel data")

    if raw[i] == ord("\r") and i + 1 < total and raw[i + 1] == ord("\n"):
        i += 2
    elif chr(raw[i]) in " \t\r\n":
        i += 1

    expected_pixels = width * height * 3
    actual_pixels = total - i
    if actual_pixels != expected_pixels:
        raise ValueError(
            f"{path}: pixel data size mismatch — expected {expected_pixels} bytes, "
            f"got {actual_pixels}"
        )
    return {
        "width": width,
        "height": height,
        "maxval": maxval,
        "size_bytes": total,
    }
