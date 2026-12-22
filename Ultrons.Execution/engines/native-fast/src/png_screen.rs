use crate::dl::{data_root, is_wayland, load_lib, now_ms, run_cmd, sym, which};
use crate::gio_dbus::{active_screencast_pipewire_node, compositor_screenshot, gio, gv_dict_asv, gv_str, gv_tuple, portal_has_permission, portal_request_call};
use crate::json::Val;
use std::collections::BTreeSet;
use std::env;
use std::ffi::{c_char, c_int, c_void, CString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const PNG_IMAGE_VERSION: u32 = 1;
const PNG_FORMAT_RGB: u32 = 2;

#[repr(C)]
struct PngImage {
    opaque: *mut c_void,
    version: u32,
    width: u32,
    height: u32,
    format: u32,
    flags: u32,
    colormap_entries: u32,
    warning_or_error: u32,
    message: [u8; 64],
}

impl Default for PngImage {
    fn default() -> Self {
        Self {
            opaque: std::ptr::null_mut(),
            version: PNG_IMAGE_VERSION,
            width: 0,
            height: 0,
            format: 0,
            flags: 0,
            colormap_entries: 0,
            warning_or_error: 0,
            message: [0u8; 64],
        }
    }
}

struct PngFns {
    begin_read: extern "C" fn(*mut PngImage, *const c_char) -> c_int,
    finish_read: extern "C" fn(*mut PngImage, *const c_void, *mut c_void, i32, *mut c_void) -> c_int,
    write_to_file: extern "C" fn(*mut PngImage, *const c_char, c_int, *const c_void, i32, *const c_void) -> c_int,
    free: extern "C" fn(*mut PngImage),
}

static LIBPNG: OnceLock<Option<PngFns>> = OnceLock::new();

fn png() -> Option<&'static PngFns> {
    LIBPNG.get_or_init(|| unsafe {
        let lib = load_lib(&["libpng16.so.16", "libpng.so"])?;
        macro_rules! s { ($n:expr) => {{ let p = sym(lib, $n); if p.is_null() { return None; } std::mem::transmute(p) }}; }
        Some(PngFns {
            begin_read: s!("png_image_begin_read_from_file"),
            finish_read: s!("png_image_finish_read"),
            write_to_file: s!("png_image_write_to_file"),
            free: s!("png_image_free"),
        })
    }).as_ref()
}

fn write_bmp_rgb(dst: &Path, w: usize, h: usize, rgb: &[u8]) -> std::io::Result<()> {
    let row_stride = (w * 3 + 3) & !3;
    let img_bytes = row_stride * h;
    let file_size = 54 + img_bytes;
    let mut buf = Vec::with_capacity(file_size);
    buf.extend_from_slice(b"BM");
    buf.extend_from_slice(&(file_size as u32).to_le_bytes());
    buf.extend_from_slice(&[0u8; 4]);
    buf.extend_from_slice(&54u32.to_le_bytes());
    buf.extend_from_slice(&40u32.to_le_bytes());
    buf.extend_from_slice(&(w as i32).to_le_bytes());
    buf.extend_from_slice(&(h as i32).to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&24u16.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(&(img_bytes as u32).to_le_bytes());
    buf.extend_from_slice(&[0u8; 16]);
    for y in (0..h).rev() {
        let row = &rgb[y * w * 3..(y + 1) * w * 3];
        for px in row.chunks_exact(3) {
            buf.push(px[2]); buf.push(px[1]); buf.push(px[0]);
        }
        buf.resize(buf.len() + (row_stride - w * 3), 0);
    }
    fs::write(dst, buf)
}

pub fn verify_and_save_image(src: &Path, dst: &Path, crop: Option<(i32, i32, i32, i32)>) -> (bool, bool, Val) {
    let Ok(meta_fs) = fs::metadata(src) else { return (false, false, Val::Null); };
    if !meta_fs.is_file() || meta_fs.len() < 64 {
        return (false, false, Val::Null);
    }
    let Some(p) = png() else {
        if src != dst && fs::copy(src, dst).is_err() {
            return (false, false, Val::Null);
        }
        let sz = fs::metadata(dst).map(|m| m.len() as i64).unwrap_or(0);
        return (true, true, Val::obj([("bytes", sz.into())]));
    };
    let mut img = PngImage::default();
    let Ok(c_src) = CString::new(src.to_string_lossy().as_bytes()) else { return (false, false, Val::Null); };
    if (p.begin_read)(&mut img, c_src.as_ptr()) == 0 {
        (p.free)(&mut img);
        return (false, false, Val::Null);
    }
    img.format = PNG_FORMAT_RGB;
    let (mut w, mut h) = (img.width as usize, img.height as usize);
    if w < 16 || h < 16 || w > 16384 || h > 16384 {
        (p.free)(&mut img);
        return (false, false, Val::Null);
    }
    let mut pixels = vec![0u8; w * h * 3];
    if (p.finish_read)(&mut img, std::ptr::null(), pixels.as_mut_ptr() as *mut c_void, (w * 3) as i32, std::ptr::null_mut()) == 0 {
        (p.free)(&mut img);
        return (false, false, Val::Null);
    }
    if let Some((cl, ct, cw, ch)) = crop {
        if cw > 8 && ch > 8 {
            let x0 = cl.clamp(0, (w - 1) as i32) as usize;
            let y0 = ct.clamp(0, (h - 1) as i32) as usize;
            let x1 = (cl + cw).clamp(x0 as i32 + 1, w as i32) as usize;
            let y1 = (ct + ch).clamp(y0 as i32 + 1, h as i32) as usize;
            let nw = x1 - x0;
            let nh = y1 - y0;
            if nw >= 16 && nh >= 16 {
                let mut cropped = Vec::with_capacity(nw * nh * 3);
                for yy in y0..y1 {
                    let s_off = (yy * w + x0) * 3;
                    cropped.extend_from_slice(&pixels[s_off..s_off + nw * 3]);
                }
                pixels = cropped;
                w = nw;
                h = nh;
            }
        }
    }
    let mut non_black = 0i64;
    let mut distinct: BTreeSet<(u8, u8, u8)> = BTreeSet::new();
    for i in 0..24 {
        for j in 0..24 {
            let sx = (((w as f64) * (i as f64 + 0.5) / 24.0) as usize).min(w - 1);
            let sy = (((h as f64) * (j as f64 + 0.5) / 24.0) as usize).min(h - 1);
            let idx = (sy * w + sx) * 3;
            let (r, g, b) = (pixels[idx], pixels[idx + 1], pixels[idx + 2]);
            if r as u16 + g as u16 + b as u16 > 12 { non_black += 1; }
            distinct.insert((r, g, b));
        }
    }
    let content_verified = non_black >= 4 && (distinct.len() >= 2 || non_black >= 288);
    let is_bmp = dst.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("bmp")).unwrap_or(false);
    let fmt = if is_bmp { "BMP" } else { "PNG" };
    let write_ok = if is_bmp {
        write_bmp_rgb(dst, w, h, &pixels).is_ok()
    } else if let Ok(c_dst) = CString::new(dst.to_string_lossy().as_bytes()) {
        let mut out_img = PngImage {
            version: PNG_IMAGE_VERSION,
            width: w as u32,
            height: h as u32,
            format: PNG_FORMAT_RGB,
            ..Default::default()
        };
        let rc = (p.write_to_file)(&mut out_img, c_dst.as_ptr(), 0, pixels.as_ptr() as *const c_void, (w * 3) as i32, std::ptr::null());
        rc != 0
    } else { false };
    if !write_ok {
        return (false, false, Val::Null);
    }
    let meta = Val::obj([
        ("width", (w as i64).into()),
        ("height", (h as i64).into()),
        ("nonBlackSamples", non_black.into()),
        ("distinctSamples", (distinct.len() as i64).into()),
        ("format", fmt.into()),
    ]);
    (true, content_verified, meta)
}

fn vision_policy() -> Val {
    Val::obj([
        ("objectDetectionOnly", false.into()),
        ("ocrForbidden", false.into()),
        ("multimodalEnabled", true.into()),
        ("textSource", "multimodal_and_atspi2".into()),
    ])
}

fn finish_grab(backend: &str, out_path: &Path, saved: bool, verified: bool, meta: Val, blank_err: &str) -> Option<Val> {
    if !saved { return None; }
    let bytes = fs::metadata(out_path).map(|m| m.len() as i64).unwrap_or(0);
    let mut out = Val::obj([
        ("ok", verified.into()),
        ("backend", backend.into()),
        ("outputPath", out_path.to_string_lossy().into_owned().into()),
        ("bytes", bytes.into()),
        ("contentVerified", verified.into()),
        ("visionPolicy", vision_policy()),
    ]);
    if let Val::Obj(m) = meta {
        for (k, v) in m { out.set(k, v); }
    }
    if !verified { out.set("error", blank_err.into()); }
    Some(out)
}

pub fn cmd_screen_grab(args: &Val) -> Val {
    let out_raw = args.get_str("output").or_else(|| args.get_str("outputPath")).unwrap_or("").trim();
    let out_path = if !out_raw.is_empty() {
        PathBuf::from(out_raw)
    } else {
        let dir = data_root().join("captures");
        let _ = fs::create_dir_all(&dir);
        dir.join(format!("linux-screen-{}.png", now_ms()))
    };
    if let Some(par) = out_path.parent() { let _ = fs::create_dir_all(par); }
    if !crate::dl::has_display() {
        return Val::obj([("ok", false.into()), ("error", "No graphical display (DISPLAY/WAYLAND_DISPLAY) available for screen capture.".into()), ("visionPolicy", vision_policy())]);
    }
    let hwnd = args.get_i64("hwnd").unwrap_or(0);
    let mut selector = String::new();
    let mut crop: Option<(i32, i32, i32, i32)> = None;
    if hwnd > 0 {
        let (rows, _) = crate::atspi::collect_windows(60, "", &[], false, 0);
        let Some(row) = rows.into_iter().find(|r| r.get_i64("hwnd") == Some(hwnd)) else {
            return Val::obj([("ok", false.into()), ("error", format!("Invalid or unavailable window handle: {hwnd}").into()), ("visionPolicy", vision_policy())]);
        };
        selector = row.get_string_lossy("compositorId");
        if selector.is_empty() { selector = row.get_string_lossy("pid"); }
        if selector.is_empty() { selector = row.get_string_lossy("title"); }
        if let Some(b) = row.get("bounds") {
            crop = Some((
                b.get_i64("left").unwrap_or(0) as i32,
                b.get_i64("top").unwrap_or(0) as i32,
                b.get_i64("width").unwrap_or(0) as i32,
                b.get_i64("height").unwrap_or(0) as i32,
            ));
        }
    }
    let tmp_png = out_path.with_extension("tmp.png");
    let _cleanup = DeferRemove(&tmp_png);

    if compositor_screenshot(&tmp_png.to_string_lossy(), &selector).is_ok() {
        let (s, v, m) = verify_and_save_image(&tmp_png, &out_path, if selector.is_empty() { crop } else { None });
        if let Some(res) = finish_grab("ultron_gnome_compositor", &out_path, s, v, m, "Compositor screenshot produced a blank frame.") {
            return res;
        }
    }

    let pw_node = args.get_i64("pipewireNodeId").filter(|&n| n > 0).or_else(active_screencast_pipewire_node).unwrap_or(0);
    if pw_node > 0 && which("gst-launch-1.0").is_some() {
        let tmp_s = tmp_png.to_string_lossy();
        for pipe in [
            format!("pipewiresrc path={pw_node} num-buffers=1 ! videoconvert ! pngenc ! filesink location={tmp_s}"),
            format!("pipewiresrc path={pw_node} num-buffers=1 ! glupload ! gldownload ! videoconvert ! pngenc ! filesink location={tmp_s}"),
        ] {
            let parts: Vec<&str> = pipe.split_whitespace().collect();
            let (rc, _, _) = run_cmd("gst-launch-1.0", &parts, None, 4000);
            if rc == 0 {
                let (s, v, m) = verify_and_save_image(&tmp_png, &out_path, crop);
                if let Some(res) = finish_grab("pipewire_screencast", &out_path, s, v, m, "PipeWire ScreenCast frame had blank/uniform pixels.") {
                    return res;
                }
            }
        }
    }

    let way = is_wayland();
    let tmp_s = tmp_png.to_string_lossy().into_owned();
    let mut cmds: Vec<(&str, Vec<String>)> = Vec::new();
    if way && which("grim").is_some() {
        if let Some((l, t, w, h)) = crop.filter(|c| c.2 > 8 && c.3 > 8) {
            cmds.push(("grim", vec!["-g".into(), format!("{l},{t} {w}x{h}"), tmp_s.clone()]));
        } else {
            cmds.push(("grim", vec![tmp_s.clone()]));
        }
    }
    if which("gnome-screenshot").is_some() { cmds.push(("gnome-screenshot", vec!["-f".into(), tmp_s.clone()])); }
    if !way {
        if which("scrot").is_some() { cmds.push(("scrot", vec![tmp_s.clone()])); }
        if which("import").is_some() { cmds.push(("import", vec!["-window".into(), "root".into(), tmp_s.clone()])); }
    }
    for (bin, argv) in cmds {
        let refs: Vec<&str> = argv.iter().map(String::as_str).collect();
        if run_cmd(bin, &refs, None, 8000).0 == 0 {
            let (s, v, m) = verify_and_save_image(&tmp_png, &out_path, if bin == "grim" { None } else { crop });
            if let Some(res) = finish_grab(bin, &out_path, s, v, m, "Captured frame failed non-blank pixel verification.") {
                return res;
            }
        }
    }

    if args.get_bool("usePortal") == Some(true) || portal_has_permission("screenshot", "screenshot") {
        if let Some(g) = gio() {
            let tok = format!("ultron_ss_{}_{}", std::process::id(), now_ms() % 1_000_000);
            let interactive = args.get_bool("interactive").unwrap_or(false) as i32;
            let p = unsafe { gv_tuple(g, &[gv_str(g, ""), gv_dict_asv(g, &[("handle_token", gv_str(g, &tok)), ("interactive", (g.g_variant_new_boolean)(interactive))])]) };
            if let Ok((0, res)) = portal_request_call("org.freedesktop.portal.Screenshot", "Screenshot", p, &tok, 8000) {
                let uri = res.get_str("uri").unwrap_or("");
                if let Some(raw_p) = uri.strip_prefix("file://") {
                    let dec = percent_decode(raw_p);
                    let (s, v, m) = verify_and_save_image(Path::new(&dec), &out_path, crop);
                    if let Some(out) = finish_grab("xdg_desktop_portal_screenshot", &out_path, s, v, m, "Portal screenshot produced a blank frame.") {
                        return out;
                    }
                }
            }
        }
    }

    if (!way || args.get_bool("allowXwaylandFallback") == Some(true)) && env::var_os("DISPLAY").is_some() && which("gst-launch-1.0").is_some() {
        let loc = format!("location={tmp_s}");
        if run_cmd("gst-launch-1.0", &["ximagesrc", "num-buffers=1", "use-damage=0", "!", "videoconvert", "!", "pngenc", "!", "filesink", &loc], None, 2500).0 == 0 {
            let (s, v, m) = verify_and_save_image(&tmp_png, &out_path, crop);
            if s && v {
                return finish_grab("gstreamer_ximagesrc", &out_path, true, true, m, "").unwrap();
            }
            if s && !v {
                let _ = fs::remove_file(&out_path);
                return Val::obj([
                    ("ok", false.into()), ("backend", "gstreamer_ximagesrc".into()), ("contentVerified", false.into()),
                    ("error", "X11/XWayland capture produced a blank/black frame (compositor Wayland isolation active).".into()),
                    ("permissionRequired", true.into()), ("visionPolicy", vision_policy()),
                ]);
            }
        }
    }

    Val::obj([
        ("ok", false.into()), ("contentVerified", false.into()), ("permissionRequired", way.into()),
        ("sessionType", env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "headless".into()).into()),
        ("error", "Screen capture requires an authorized xdg-desktop-portal ScreenCast/Screenshot grant or grim/gnome-screenshot on Wayland.".into()),
        ("visionPolicy", vision_policy()),
    ])
}

pub fn cmd_screen_ocr(args: &Val) -> Val {
    let mut img_path = args.get_str("imagePath").or_else(|| args.get_str("outputPath")).unwrap_or("").trim().to_string();
    if img_path.is_empty() || !Path::new(&img_path).is_file() {
        let grab = cmd_screen_grab(&Val::obj([("hwnd", args.get_i64("hwnd").unwrap_or(0).into())]));
        if grab.get_bool("ok") != Some(true) {
            return grab;
        }
        img_path = grab.get_str("outputPath").unwrap_or("").to_string();
    }
    if which("tesseract").is_some() {
        let lang = args.get_str("lang").unwrap_or("eng+ben").trim();
        let attempts: [Vec<&str>; 4] = [
            vec![&img_path, "stdout", "-l", lang, "--psm", "6"],
            vec![&img_path, "stdout", "-l", lang, "--psm", "11"],
            vec![&img_path, "stdout", "--psm", "6"],
            vec![&img_path, "stdout", "--psm", "11"],
        ];
        let mut last_rc = 1;
        let mut last_err = String::new();
        for argv in attempts {
            let (rc, out, err) = run_cmd("tesseract", &argv, None, 12000);
            last_rc = rc;
            if rc == 0 {
                let trimmed: String = out.trim().chars().take(16000).collect();
                if !trimmed.is_empty() {
                    return Val::obj([("ok", true.into()), ("backend", "native_tesseract_ocr".into()), ("imagePath", img_path.into()), ("text", trimmed.into())]);
                }
            } else if !err.trim().is_empty() {
                last_err = err;
            }
        }
        if last_rc == 0 {
            return Val::obj([("ok", true.into()), ("backend", "native_tesseract_ocr".into()), ("imagePath", img_path.into()), ("text", "".into())]);
        }
        return Val::obj([("ok", false.into()), ("backend", "native_tesseract_ocr".into()), ("imagePath", img_path.into()), ("error", last_err.chars().take(300).collect::<String>().into())]);
    }
    Val::obj([("ok", false.into()), ("imagePath", img_path.into()), ("error", "tesseract binary not installed; use multimodal screenshot vision directly.".into())])
}

struct DeferRemove<'a>(&'a Path);
impl Drop for DeferRemove<'_> { fn drop(&mut self) { let _ = fs::remove_file(self.0); } }

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn png_verify_blank_vs_rich_crop_and_bmp() {
        let Some(p) = png() else { return; };
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("ultron-rust-png-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let blank_p = dir.join("blank.png");
        let rich_p = dir.join("rich.png");
        let out_bmp = dir.join("out.bmp");

        let write_raw = |path: &Path, w: u32, h: u32, rgb: &[u8]| {
            let cs = CString::new(path.to_string_lossy().as_bytes()).unwrap();
            let mut im = PngImage { version: PNG_IMAGE_VERSION, width: w, height: h, format: PNG_FORMAT_RGB, ..Default::default() };
            assert_ne!((p.write_to_file)(&mut im, cs.as_ptr(), 0, rgb.as_ptr() as *const c_void, (w * 3) as i32, std::ptr::null()), 0);
        };
        write_raw(&blank_p, 200, 200, &vec![0u8; 200 * 200 * 3]);
        let (s1, v1, _) = verify_and_save_image(&blank_p, &out_bmp, None);
        assert!(s1 && !v1);

        let mut rich = vec![20u8; 300 * 200 * 3];
        for y in 40..150 {
            for x in 40..220 {
                let idx = (y * 300 + x) * 3;
                rich[idx] = 240; rich[idx + 1] = 180; rich[idx + 2] = 60;
            }
        }
        write_raw(&rich_p, 300, 200, &rich);
        let (s2, v2, meta) = verify_and_save_image(&rich_p, &out_bmp, Some((20, 20, 200, 140)));
        assert!(s2 && v2);
        assert_eq!(meta.get_str("format"), Some("BMP"));
        assert_eq!(meta.get_i64("width"), Some(200));
        assert_eq!(meta.get_i64("height"), Some(140));
        let _ = fs::remove_dir_all(&dir);
    }
}
