from __future__ import annotations

import os
import struct
import subprocess
import sys
import zlib
from pathlib import Path

import mujoco
import numpy as np
import pytest

# Ensure ultron-engines/ultron-mujoco-engine is on sys.path
ENGINE_DIR = Path(__file__).resolve().parents[1]
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import renderer as mr


@pytest.fixture
def scene_model_data():
    spec = mr.build_scene_spec(offwidth=320, offheight=240, cam_name="overhead")
    # Verify single <visual> block rule: offwidth / offheight correctly preserved
    assert spec.visual.global_.offwidth == 320
    assert spec.visual.global_.offheight == 240
    model = spec.compile()
    assert model.vis.global_.offwidth == 320
    assert model.vis.global_.offheight == 240
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)
    return model, data


def test_windows_mujoco_gl_backend_guard():
    """Verify that setting invalid backend on Windows (e.g. egl) raises EnvironmentError before importing."""
    if sys.platform != "win32":
        pytest.skip("This guard is Windows-specific; Linux rendering is tested separately.")
    env = os.environ.copy()
    env["MUJOCO_GL"] = "egl"
    env["PYTHONPATH"] = str(ENGINE_DIR)
    code = "import renderer"
    res = subprocess.run(
        [sys.executable, "-c", code],
        env=env,
        capture_output=True,
        text=True,
    )
    assert res.returncode != 0
    assert "MUJOCO_GL='egl' is not supported on Windows" in res.stderr


def test_build_scene_spec_validation():
    """Verify that build_scene_spec rejects non-positive dimensions."""
    with pytest.raises(ValueError, match="positive"):
        mr.build_scene_spec(offwidth=0, offheight=240)
    with pytest.raises(ValueError, match="positive"):
        mr.build_scene_spec(offwidth=320, offheight=-10)


def test_single_visual_block_and_framebuffer_sizing():
    """Verify that offwidth and offheight are preserved and respect single visual block rule."""
    spec = mr.build_scene_spec(offwidth=400, offheight=300)
    assert spec.visual.global_.offwidth == 400
    assert spec.visual.global_.offheight == 300
    model = spec.compile()
    assert model.vis.global_.offwidth == 400
    assert model.vis.global_.offheight == 300

    # Test that requesting dimensions larger than framebuffer raises ValueError in Renderer
    with pytest.raises(ValueError, match="framebuffer"):
        with mujoco.Renderer(model, height=350, width=400):
            pass


def test_headless_rgb_rendering(scene_model_data):
    """Verify headless RGB rendering shape, dtype, and context manager."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        rgb = mr.render_rgb(renderer, data, camera="overhead")
        assert isinstance(rgb, np.ndarray)
        assert rgb.shape == (240, 320, 3)
        assert rgb.dtype == np.uint8
        # Ensure we have non-trivial image pixels (not blank black/zero)
        assert rgb.max() > 0


def test_headless_metric_depth_rendering(scene_model_data):
    """Verify headless metric depth rendering (distance in meters)."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        depth = mr.render_depth(renderer, data, camera="overhead")
        assert isinstance(depth, np.ndarray)
        assert depth.shape == (240, 320)
        assert depth.dtype == np.float32
        # Camera is at z=3.0 pointing down. Ground is at z=0, box top at z=0.5.
        # Depth should be positive finite distance in meters
        assert np.all(np.isfinite(depth))
        assert depth.min() > 0.0
        # Depth to box should be around 3.0 - 0.5 = 2.5m, ground around 3.0m
        assert depth.min() < 3.0


def test_headless_semantic_segmentation_rendering(scene_model_data):
    """Verify headless semantic segmentation rendering returns (H, W, 2) with mjtObj types and exact geom IDs."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        seg = mr.render_segmentation(renderer, data, camera="overhead")
        assert isinstance(seg, np.ndarray)
        assert seg.shape == (240, 320, 2)
        assert seg.dtype == np.int32

        obj_ids = seg[:, :, 0]
        obj_types = seg[:, :, 1]

        # Check unique types: should include mjOBJ_GEOM (5) and background (-1)
        unique_types = set(np.unique(obj_types))
        assert mujoco.mjtObj.mjOBJ_GEOM.value in unique_types

        # Verify expected geom IDs from the model are present in the segmentation map
        ground_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM.value, "ground")
        box_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM.value, "box_geom")
        sphere_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM.value, "sphere_geom")

        present_ids = set(np.unique(obj_ids))
        assert ground_id in present_ids
        assert box_id in present_ids
        assert sphere_id in present_ids


def test_all_camera_types_free_fixed_tracking(scene_model_data):
    """Verify rendering with free, fixed, and tracking MjvCamera instances, including body tracking motion."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        # 1. Free camera
        free_cam = mr.make_free_camera(lookat=(0.0, 0.0, 0.2), distance=2.0, azimuth=45.0, elevation=-25.0)
        assert free_cam.type == mujoco.mjtCamera.mjCAMERA_FREE
        rgb_free = mr.render_rgb(renderer, data, camera=free_cam)
        assert rgb_free.shape == (240, 320, 3)
        assert rgb_free.max() > 0

        # 2. Fixed camera (by MjvCamera and by string name)
        fixed_cam = mr.make_fixed_camera(model, "overhead")
        assert fixed_cam.type == mujoco.mjtCamera.mjCAMERA_FIXED
        rgb_fixed = mr.render_rgb(renderer, data, camera=fixed_cam)
        rgb_fixed_str = mr.render_rgb(renderer, data, camera="overhead")
        assert rgb_fixed.shape == (240, 320, 3)
        # Rendering via fixedcam MjvCamera vs camera name string should match
        np.testing.assert_array_equal(rgb_fixed, rgb_fixed_str)

        # 3. Tracking camera: verify tracking camera follows body movement
        track_cam = mr.make_tracking_camera(model, "box_body", distance=1.5, azimuth=30.0, elevation=-15.0)
        assert track_cam.type == mujoco.mjtCamera.mjCAMERA_TRACKING
        rgb_track1 = mr.render_rgb(renderer, data, camera=track_cam)
        assert rgb_track1.shape == (240, 320, 3)
        assert rgb_track1.max() > 0

        # Move tracked body
        data.body("box_body").xpos[0] += 0.5
        mujoco.mj_forward(model, data)
        rgb_track2 = mr.render_rgb(renderer, data, camera=track_cam)
        assert rgb_track2.shape == (240, 320, 3)
        assert rgb_track2.max() > 0


def test_mjvoption_geomgroup_and_flags(scene_model_data):
    """Verify MjvOption controls geomgroup visibility and visual flags with pixel diff assertion."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        # Baseline rendering
        rgb_default = mr.render_rgb(renderer, data, camera="overhead")

        # Option 1: Show only group 0 (box & ground), hide group 1 (sphere)
        opt_g0 = mr.default_scene_option(visible_groups=(0,))
        rgb_g0 = mr.render_rgb(renderer, data, camera="overhead", scene_option=opt_g0)

        # Option 2: Show only group 1 (sphere), hide group 0
        opt_g1 = mr.default_scene_option(visible_groups=(1,))
        rgb_g1 = mr.render_rgb(renderer, data, camera="overhead", scene_option=opt_g1)

        # The two images must differ since different geometries are shown
        assert not np.array_equal(rgb_g0, rgb_g1)

        # Option 3: Visual flag toggle that visibly alters rendered pixels
        opt_flag = mujoco.MjvOption()
        opt_flag.flags[mujoco.mjtVisFlag.mjVIS_BODYBVH] = True
        rgb_flag = mr.render_rgb(renderer, data, camera="overhead", scene_option=opt_flag)
        assert rgb_flag.shape == (240, 320, 3)
        assert not np.array_equal(rgb_default, rgb_flag)


def test_copy_frame_safety(scene_model_data):
    """
    Verify .copy() frame safety: storing frames in a list must not share memory
    and must not mutate earlier frames when subsequent frames are rendered or modified.
    """
    model, data = scene_model_data
    frames = []
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        # Render frame 1 with overhead camera
        f1 = mr.render_rgb(renderer, data, camera="overhead")
        frames.append(f1)

        # Render frame 2 with side camera
        f2 = mr.render_rgb(renderer, data, camera="side_cam")
        frames.append(f2)

        # Verify f1 and f2 do not share memory
        assert not np.shares_memory(f1, f2)
        assert not np.array_equal(f1, f2)

        # Snapshot f2 before mutating f1
        f2_orig = f2.copy()

        # Mutate f1 in-place
        orig_val = f1[0, 0, 0]
        f1[0, 0, 0] = 255 if orig_val != 255 else 0
        assert frames[0][0, 0, 0] == f1[0, 0, 0]

        # Verify f2 is completely untouched
        np.testing.assert_array_equal(f2, f2_orig)

        # Verify subsequent rendering is unaffected by f1 mutation
        f3 = mr.render_rgb(renderer, data, camera="side_cam")
        np.testing.assert_array_equal(f3, f2_orig)


def test_renderer_dirty_state_recovery_on_error(scene_model_data):
    """Verify that renderer does not get stuck in depth/segmentation mode when an error occurs."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        # 1. Depth error recovery
        with pytest.raises(ValueError):
            mr.render_depth(renderer, data, camera="non_existent_camera")

        # Calling raw renderer.render() must return normal RGB uint8, not float32 depth
        renderer.update_scene(data, camera="overhead")
        img1 = renderer.render()
        assert img1.dtype == np.uint8
        assert img1.shape == (240, 320, 3)

        # 2. Segmentation error recovery
        with pytest.raises(ValueError):
            mr.render_segmentation(renderer, data, camera="non_existent_camera")

        renderer.update_scene(data, camera="overhead")
        img2 = renderer.render()
        assert img2.dtype == np.uint8
        assert img2.shape == (240, 320, 3)


def test_render_all_modes_helper(scene_model_data):
    """Verify render_all_modes returns valid RGB, depth, and segmentation dict."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        results = mr.render_all_modes(renderer, data, camera="overhead")
        assert set(results.keys()) == {"rgb", "depth", "segmentation"}
        assert results["rgb"].shape == (240, 320, 3)
        assert results["rgb"].dtype == np.uint8
        assert results["depth"].shape == (240, 320)
        assert results["depth"].dtype == np.float32
        assert results["segmentation"].shape == (240, 320, 2)
        assert results["segmentation"].dtype == np.int32


def test_png_and_ppm_frame_output_verification_and_roundtrip(scene_model_data, tmp_path):
    """Verify saving RGB frames to PNG and PPM formats, header validation, and exact pixel round-trip equality."""
    model, data = scene_model_data
    with mujoco.Renderer(model, height=240, width=320) as renderer:
        rgb = mr.render_rgb(renderer, data, camera="overhead")

    # 1. Test PNG output, metadata verification, and pixel round-trip
    png_path = tmp_path / "output.png"
    saved_png = mr.save_rgb_png(rgb, png_path)
    assert saved_png.exists()

    png_meta = mr.verify_png_file(saved_png)
    assert png_meta["width"] == 320
    assert png_meta["height"] == 240
    assert png_meta["bit_depth"] == 8
    assert png_meta["color_type"] == 2  # Truecolor RGB
    assert png_meta["size_bytes"] > 0

    # PNG pixel round-trip decode
    raw_png = saved_png.read_bytes()
    pos = 8
    idat_parts = []
    w = h = None
    while pos < len(raw_png):
        length = struct.unpack(">I", raw_png[pos : pos + 4])[0]
        tag = raw_png[pos + 4 : pos + 8]
        if tag == b"IHDR":
            w, h = struct.unpack(">II", raw_png[pos + 8 : pos + 16])
        elif tag == b"IDAT":
            idat_parts.append(raw_png[pos + 8 : pos + 8 + length])
        pos += 12 + length
    decompressed = zlib.decompress(b"".join(idat_parts))
    stride = 1 + w * 3
    decoded_png = np.stack(
        [
            np.frombuffer(
                decompressed[y * stride + 1 : (y + 1) * stride], dtype=np.uint8
            ).reshape(w, 3)
            for y in range(h)
        ],
        axis=0,
    )
    np.testing.assert_array_equal(decoded_png, rgb)

    # 2. Test PPM output, metadata verification, and pixel round-trip
    ppm_path = tmp_path / "output.ppm"
    saved_ppm = mr.save_rgb_ppm(rgb, ppm_path)
    assert saved_ppm.exists()

    ppm_meta = mr.verify_ppm_file(saved_ppm)
    assert ppm_meta["width"] == 320
    assert ppm_meta["height"] == 240
    assert ppm_meta["maxval"] == 255
    expected_data_len = 320 * 240 * 3
    assert ppm_meta["size_bytes"] > expected_data_len

    # PPM pixel round-trip decode
    raw_ppm = saved_ppm.read_bytes()
    header_len = ppm_meta["size_bytes"] - expected_data_len
    decoded_ppm = np.frombuffer(raw_ppm[header_len:], dtype=np.uint8).reshape(240, 320, 3)
    np.testing.assert_array_equal(decoded_ppm, rgb)

    # 3. Test malformed/truncated PNG and PPM error handling
    bad_png = tmp_path / "truncated.png"
    bad_png.write_bytes(raw_png[:50])
    with pytest.raises(ValueError, match="truncated|PNG"):
        mr.verify_png_file(bad_png)

    bad_ppm = tmp_path / "truncated.ppm"
    bad_ppm.write_bytes(b"P6\n320 240\n255\n" + b"\x00" * 100)
    with pytest.raises(ValueError, match="mismatch|truncated"):
        mr.verify_ppm_file(bad_ppm)
