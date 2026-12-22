use crate::dl::{now_ms, proc_exe, run_cmd, sysconf, which};
use crate::gio_dbus::power_profile_dbus;
use crate::json::Val;
use crate::sys_fs::ultron_scan_proc_full;
use std::collections::HashMap;
use std::fs;
use std::os::unix::io::RawFd;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

const IDEAPAD_SYSFS: &str = "/sys/bus/platform/drivers/ideapad_acpi/VPC2004:00";
const PLATFORM_PROFILE: &str = "/sys/firmware/acpi/platform_profile";
const PLATFORM_CHOICES: &str = "/sys/firmware/acpi/platform_profile_choices";

fn read_int_or_str(p: &Path) -> Val {
    match fs::read_to_string(p) {
        Ok(raw) => {
            let s = raw.trim();
            if let Ok(n) = s.parse::<i64>() { Val::Num(n as f64) } else { Val::Str(s.to_string()) }
        }
        Err(_) => Val::Null,
    }
}

pub fn acpi_status() -> Val {
    let dir = Path::new(IDEAPAD_SYSFS);
    let present = dir.is_dir();
    let choices: Vec<Val> = fs::read_to_string(PLATFORM_CHOICES)
        .unwrap_or_default()
        .split_whitespace()
        .map(|s| s.into())
        .collect();
    let is_one = |name: &str| matches!(read_int_or_str(&dir.join(name)), Val::Num(n) if n == 1.0);
    let prof_exists = Path::new(PLATFORM_PROFILE).is_file();
    Val::obj([
        ("ok", (present || prof_exists).into()),
        ("backend", "lenovo_ideapad_acpi_sysfs".into()),
        ("ideapadAcpiPresent", present.into()),
        ("conservationMode", if present { is_one("conservation_mode").into() } else { Val::Null }),
        ("rapidCharge", if present { is_one("usb_charging").into() } else { Val::Null }),
        ("fanMode", if present { read_int_or_str(&dir.join("fan_mode")) } else { Val::Null }),
        ("fnLock", if present { is_one("fn_lock").into() } else { Val::Null }),
        ("cameraPower", if present { is_one("camera_power").into() } else { Val::Null }),
        ("platformProfile", read_int_or_str(Path::new(PLATFORM_PROFILE))),
        ("platformProfileChoices", Val::Arr(choices)),
    ])
}

pub fn acpi_set_feature(feature: &str, value: Option<&Val>, dry_run: bool) -> Val {
    let key = feature.trim().to_ascii_lowercase();
    let val_raw = match value {
        Some(Val::Str(s)) => s.trim().to_ascii_lowercase(),
        Some(Val::Bool(b)) => (if *b { "1" } else { "0" }).into(),
        Some(Val::Num(n)) => (*n as i64).to_string(),
        _ => String::new(),
    };
    let (target_path, write_val) = if key == "platform_profile" {
        let choices = fs::read_to_string(PLATFORM_CHOICES).unwrap_or_else(|_| "low-power balanced performance".into());
        if !choices.split_whitespace().any(|c| c == val_raw) {
            return Val::obj([("ok", false.into()), ("error", format!("Invalid platform_profile '{val_raw}'.").into())]);
        }
        (Path::new(PLATFORM_PROFILE).to_path_buf(), val_raw)
    } else {
        let (fname, is_fan) = match key.as_str() {
            "conservation_mode" => ("conservation_mode", false),
            "rapid_charge" | "usb_charging" => ("usb_charging", false),
            "fn_lock" => ("fn_lock", false),
            "fan_mode" => ("fan_mode", true),
            _ => return Val::obj([("ok", false.into()), ("error", format!("Unsupported Lenovo ACPI feature: {key}").into())]),
        };
        let norm = if is_fan {
            if !matches!(val_raw.as_str(), "0" | "1" | "2") {
                return Val::obj([("ok", false.into()), ("error", format!("Invalid value '{val_raw}' for {key}.").into())]);
            }
            val_raw
        } else {
            match val_raw.as_str() {
                "1" | "on" | "true" => "1".into(),
                "0" | "off" | "false" => "0".into(),
                _ => return Val::obj([("ok", false.into()), ("error", format!("Invalid value '{val_raw}' for {key}.").into())]),
            }
        };
        (Path::new(IDEAPAD_SYSFS).join(fname), norm)
    };
    if !target_path.exists() {
        return Val::obj([("ok", false.into()), ("error", format!("Sysfs control not present: {}", target_path.display()).into())]);
    }
    if dry_run {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "lenovo_ideapad_acpi_sysfs".into()), ("feature", key.into()), ("value", write_val.into()), ("path", target_path.to_string_lossy().into_owned().into())]);
    }
    if fs::write(&target_path, format!("{write_val}\n")).is_ok() {
        return Val::obj([("ok", true.into()), ("backend", "lenovo_ideapad_acpi_sysfs".into()), ("feature", key.into()), ("value", write_val.into()), ("state", acpi_status())]);
    }
    if which("sudo").is_some() {
        let p_s = target_path.to_string_lossy().into_owned();
        let line = format!("{write_val}\n");
        if run_cmd("sudo", &["-n", "tee", &p_s], Some(line.as_bytes()), 2500).0 == 0 {
            return Val::obj([("ok", true.into()), ("backend", "lenovo_ideapad_acpi_sysfs".into()), ("feature", key.into()), ("value", write_val.into()), ("state", acpi_status())]);
        }
    }
    Val::obj([
        ("ok", false.into()),
        ("permissionRequired", true.into()),
        ("backend", "lenovo_ideapad_acpi_sysfs".into()),
        ("feature", key.into()),
        ("path", target_path.to_string_lossy().into_owned().into()),
        ("error", format!("Writing '{}' requires root/udev/sudoers sysfs permission (read-only for non-root user).", target_path.display()).into()),
    ])
}

pub fn cmd_power(args: &Val) -> Val {
    let fast = args.get_bool("fast").unwrap_or(false);
    let mut supplies = Vec::new();
    let mut has_battery = false;
    let mut ac_online: Option<bool> = None;
    let mut charging = false;
    let mut battery_pct: Option<i64> = None;

    if let Ok(entries) = fs::read_dir("/sys/class/power_supply") {
        let mut sorted: Vec<_> = entries.flatten().collect();
        sorted.sort_by_key(|e| e.file_name());
        for entry in sorted {
            let p = entry.path();
            let Ok(ptype) = fs::read_to_string(p.join("type")).map(|s| s.trim().to_string()) else { continue };
            let mut item = Val::obj([("name", entry.file_name().to_string_lossy().into_owned().into()), ("type", ptype.clone().into())]);
            if ptype == "Mains" {
                if let Ok(s) = fs::read_to_string(p.join("online")) {
                    let on = s.trim() == "1";
                    item.set("online", on.into());
                    if ac_online.is_none() || on { ac_online = Some(on); }
                }
            } else if ptype == "Battery" {
                has_battery = true;
                if let Ok(cap) = fs::read_to_string(p.join("capacity")).ok().and_then(|s| s.trim().parse::<i64>().ok()).ok_or(()) {
                    item.set("capacity", cap.into());
                    battery_pct = Some(cap);
                }
                if let Ok(st) = fs::read_to_string(p.join("status")) {
                    let s = st.trim().to_string();
                    charging = s.eq_ignore_ascii_case("charging");
                    item.set("status", s.into());
                }
            }
            supplies.push(item);
        }
    }
    let power_profile = if fast { String::new() } else { power_profile_dbus(None) };
    let on_battery = has_battery && !charging && ac_online == Some(false);
    let acpi = acpi_status();
    let mut out = Val::obj([
        ("ok", true.into()),
        ("backend", "linux_sysfs_upower".into()),
        ("hasBattery", has_battery.into()),
        ("onBattery", on_battery.into()),
        ("acOnline", ac_online.map(Val::Bool).unwrap_or(Val::Null)),
        ("charging", charging.into()),
        ("batteryPercent", battery_pct.map(Val::from).unwrap_or(Val::Null)),
        ("powerProfile", if power_profile.is_empty() { "unknown".into() } else { power_profile.into() }),
        ("supplies", Val::Arr(supplies)),
    ]);
    out.set("lenovoAcpi", acpi);
    out
}

pub fn read_meminfo_gb() -> (f64, f64) {
    let mut total_kb = 0.0f64;
    let mut avail_kb = 0.0f64;
    if let Ok(txt) = fs::read_to_string("/proc/meminfo") {
        for line in txt.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                total_kb = rest.split_whitespace().next().and_then(|n| n.parse().ok()).unwrap_or(0.0);
            } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
                avail_kb = rest.split_whitespace().next().and_then(|n| n.parse().ok()).unwrap_or(0.0);
            }
        }
    }
    let r = |kb: f64| ((kb / (1024.0 * 1024.0)) * 100.0).round() / 100.0;
    (r(total_kb), r(avail_kb))
}

pub fn read_self_rss_mb() -> f64 {
    if let Ok(txt) = fs::read_to_string("/proc/self/status") {
        for line in txt.lines() {
            if let Some(rest) = line.strip_prefix("VmRSS:") {
                if let Some(kb) = rest.split_whitespace().next().and_then(|n| n.parse::<f64>().ok()) {
                    return (kb / 1024.0 * 100.0).round() / 100.0;
                }
            }
        }
    }
    0.0
}

pub fn read_uptime_secs() -> i64 {
    fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
        .map(|v| v as i64)
        .unwrap_or(0)
}

static PREV_CPU: OnceLock<Mutex<HashMap<i32, (u64, Instant)>>> = OnceLock::new();

pub fn cmd_processes(args: &Val) -> Val {
    let query = args.get_str("query").unwrap_or("").trim().to_ascii_lowercase();
    let limit = args.get_i64("limit").unwrap_or(30).clamp(1, 200) as usize;
    let sort_cpu = args.get_str("sortBy").unwrap_or("memory").trim().eq_ignore_ascii_case("cpu");
    let clk_tck = unsafe { sysconf(2) }.max(1) as f64; // _SC_CLK_TCK
    let page_kb = (unsafe { sysconf(30) } / 1024).max(1) as f64; // _SC_PAGESIZE
    let my_uid = unsafe { crate::dl::getuid() };

    let mut cap = 131_072usize;
    let mut buf = vec![0u8; cap];
    let mut n = ultron_scan_proc_full(buf.as_mut_ptr(), cap as i32);
    if n < 0 {
        cap = ((-n as usize) + 4096).min(4 * 1024 * 1024);
        buf.resize(cap, 0);
        n = ultron_scan_proc_full(buf.as_mut_ptr(), cap as i32);
    }
    let text = if n > 0 { String::from_utf8_lossy(&buf[..n as usize]).into_owned() } else { String::new() };
    let now = Instant::now();
    let prev_map = PREV_CPU.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = prev_map.lock().ok();
    let mut rows = Vec::new();
    for line in text.lines() {
        let mut parts = line.splitn(5, '\t');
        let (Some(p), Some(r), Some(t), Some(u), Some(comm)) = (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()) else { continue };
        let (Ok(pid), Ok(rss_pages), Ok(ticks), Ok(uid)) = (p.parse::<i32>(), r.parse::<f64>(), t.parse::<u64>(), u.parse::<u32>()) else { continue };
        if !query.is_empty() && !comm.to_ascii_lowercase().contains(&query) { continue; }
        let cpu_s = ((ticks as f64 / clk_tck) * 100.0).round() / 100.0;
        let mut cpu_pct = 0.0f64;
        if let Some(ref mut m) = guard {
            if let Some((pt, pts)) = m.get(&pid) {
                let dt = now.duration_since(*pts).as_secs_f64();
                if dt > 0.05 {
                    cpu_pct = ((((ticks.saturating_sub(*pt)) as f64 / clk_tck) / dt * 100.0) * 10.0).round() / 10.0;
                }
            }
            m.insert(pid, (ticks, now));
        }
        rows.push(Val::obj([
            ("pid", pid.into()),
            ("name", comm.into()),
            ("ramMB", ((((rss_pages * page_kb) / 1024.0) * 10.0).round() / 10.0).into()),
            ("cpuSeconds", cpu_s.into()),
            ("cpuPercent", cpu_pct.max(0.0).into()),
            ("sessionId", (uid as i64).into()),
            ("sameSession", (uid == my_uid).into()),
        ]));
    }
    rows.sort_by(|a, b| {
        let k = if sort_cpu { "cpuPercent" } else { "ramMB" };
        b.get_f64(k).unwrap_or(0.0).total_cmp(&a.get_f64(k).unwrap_or(0.0))
    });
    rows.truncate(limit);
    Val::obj([("ok", true.into()), ("backend", "linux_proc_native".into()), ("rustScan", true.into()), ("count", (rows.len() as i64).into()), ("processes", Val::Arr(rows))])
}

pub fn cmd_hardware_drivers(args: &Val) -> Val {
    let flt = args.get_str("filter").unwrap_or("all").trim().to_ascii_lowercase();
    let max_devs = args.get_i64("maxDevices").unwrap_or(120).clamp(1, 250) as usize;
    let mut devs = Vec::new();
    if which("lspci").is_some() {
        let (rc, out, _) = run_cmd("lspci", &["-k"], None, 4000);
        if rc == 0 {
            let mut cur: Option<Val> = None;
            for line in out.lines() {
                if !line.starts_with([' ', '\t']) {
                    if let Some(c) = cur.take() { devs.push(c); }
                    let (slot, desc) = line.split_once(' ').unwrap_or((line, ""));
                    let (cls_n, dev_n) = desc.split_once(':').unwrap_or((desc, ""));
                    cur = Some(Val::obj([("bus", "pci".into()), ("slot", slot.into()), ("class", cls_n.trim().into()), ("name", dev_n.trim().into()), ("driver", "".into()), ("status", "OK".into())]));
                } else if let Some(ref mut c) = cur {
                    if let Some((_, drv)) = line.split_once("Kernel driver in use:") {
                        c.set("driver", drv.trim().into());
                    }
                }
            }
            if let Some(c) = cur { devs.push(c); }
        }
    }
    if which("lsusb").is_some() {
        let (rc, out, _) = run_cmd("lsusb", &[], None, 4000);
        if rc == 0 {
            for line in out.lines() {
                if let Some((_, rest)) = line.split_once(" ID ") {
                    let (id, name) = rest.split_once(' ').unwrap_or((rest, ""));
                    devs.push(Val::obj([("bus", "usb".into()), ("id", id.trim().into()), ("class", "USB".into()), ("name", name.trim().into()), ("driver", "usb".into()), ("status", "OK".into())]));
                }
            }
        }
    }
    if !flt.is_empty() && flt != "all" {
        devs.retain(|d| {
            d.get_str("class").unwrap_or("").to_ascii_lowercase().contains(&flt)
                || d.get_str("name").unwrap_or("").to_ascii_lowercase().contains(&flt)
                || d.get_str("driver").unwrap_or("").to_ascii_lowercase().contains(&flt)
        });
    }
    devs.truncate(max_devs);
    Val::obj([("ok", true.into()), ("backend", "linux_sysfs_lspci_lsusb".into()), ("count", (devs.len() as i64).into()), ("devices", Val::Arr(devs))])
}

pub fn cmd_serial_ports(args: &Val) -> Val {
    let max_ports = args.get_i64("maxPorts").unwrap_or(64).clamp(1, 128) as usize;
    let mut ports = Vec::new();
    if let Ok(entries) = fs::read_dir("/sys/class/tty") {
        let mut sorted: Vec<_> = entries.flatten().collect();
        sorted.sort_by_key(|e| e.file_name());
        for entry in sorted {
            if !entry.path().join("device").exists() { continue; }
            let name = entry.file_name().to_string_lossy().into_owned();
            let driver = fs::read_link(entry.path().join("device/driver"))
                .ok()
                .and_then(|p| p.file_name().map(|s| s.to_string_lossy().into_owned()))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "serial".into());
            ports.push(Val::obj([("port", name.clone().into()), ("device", format!("/dev/{name}").into()), ("driver", driver.into()), ("status", "present".into())]));
            if ports.len() >= max_ports { break; }
        }
    }
    Val::obj([("ok", true.into()), ("backend", "linux_sysfs_tty".into()), ("count", (ports.len() as i64).into()), ("ports", Val::Arr(ports))])
}

pub fn cmd_camera_devices() -> Val {
    let mut cams = Vec::new();
    if let Ok(entries) = fs::read_dir("/sys/class/video4linux") {
        let mut sorted: Vec<_> = entries.flatten().collect();
        sorted.sort_by_key(|e| e.file_name());
        for (idx, entry) in sorted.into_iter().enumerate() {
            let node_name = entry.file_name().to_string_lossy().into_owned();
            let label = fs::read_to_string(entry.path().join("name")).map(|s| s.trim().to_string()).unwrap_or_else(|_| node_name.clone());
            cams.push(Val::obj([("index", (idx as i64).into()), ("node", format!("/dev/{node_name}").into()), ("name", label.into())]));
        }
    }
    Val::obj([("ok", true.into()), ("backend", "linux_v4l2_sysfs".into()), ("count", (cams.len() as i64).into()), ("cameras", Val::Arr(cams))])
}

pub fn cmd_camera_capture(args: &Val) -> Val {
    let idx = args.get_i64("deviceIndex").unwrap_or(0).max(0) as usize;
    let cams_val = cmd_camera_devices();
    let Some(Val::Arr(cams)) = cams_val.get("cameras") else { return Val::obj([("ok", false.into())]); };
    if cams.is_empty() { return Val::obj([("ok", false.into()), ("error", "No V4L2 camera devices detected under /sys/class/video4linux.".into())]); }
    let Some(cam) = cams.get(idx) else { return Val::obj([("ok", false.into()), ("error", format!("Camera index {idx} out of range (found {}).", cams.len()).into())]); };
    if args.get_bool("dryRun") == Some(true) {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "linux_gstreamer_v4l2".into()), ("camera", cam.clone())]);
    }
    if which("gst-launch-1.0").is_none() {
        return Val::obj([("ok", false.into()), ("error", "gst-launch-1.0 is not available for camera capture.".into())]);
    }
    let out_raw = args.get_str("output").or_else(|| args.get_str("outputPath")).unwrap_or("").trim();
    let out_path = if !out_raw.is_empty() { Path::new(out_raw).to_path_buf() } else {
        let dir = crate::dl::data_root().join("captures");
        let _ = fs::create_dir_all(&dir);
        dir.join(format!("camera-{idx}-{}.png", now_ms()))
    };
    if let Some(p) = out_path.parent() { let _ = fs::create_dir_all(p); }
    let dev = format!("device={}", cam.get_str("node").unwrap_or("/dev/video0"));
    let loc = format!("location={}", out_path.to_string_lossy());
    let (rc, _, err) = run_cmd("gst-launch-1.0", &["v4l2src", &dev, "num-buffers=1", "!", "videoconvert", "!", "pngenc", "!", "filesink", &loc], None, 6000);
    if rc != 0 {
        return Val::obj([("ok", false.into()), ("error", err.into())]);
    }
    let bytes = fs::metadata(&out_path).map(|m| m.len() as i64).unwrap_or(0);
    if bytes < 128 { return Val::obj([("ok", false.into()), ("error", "Camera frame capture did not produce a valid PNG.".into())]); }
    Val::obj([("ok", true.into()), ("backend", "linux_gstreamer_v4l2".into()), ("outputPath", out_path.to_string_lossy().into_owned().into()), ("bytes", bytes.into())])
}

pub fn unused_helper_ref(_fd: RawFd, _pid: i32) {
    let _ = proc_exe(0);
}
