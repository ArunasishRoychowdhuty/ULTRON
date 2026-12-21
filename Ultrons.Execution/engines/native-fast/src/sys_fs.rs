use std::{
    ffi::c_char,
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    mem::ManuallyDrop,
    os::unix::{fs::MetadataExt, io::FromRawFd},
    slice,
};

const IN_CLOSE_WRITE: u32 = 0x0000_0008;
const IN_MOVED_FROM: u32 = 0x0000_0040;
const IN_MOVED_TO: u32 = 0x0000_0080;
const IN_CREATE: u32 = 0x0000_0100;
const IN_DELETE: u32 = 0x0000_0200;
const IN_DELETE_SELF: u32 = 0x0000_0400;
const IN_ISDIR: u32 = 0x4000_0000;

fn is_transient_or_sensitive(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    if low.is_empty() || low.starts_with("~$") || low.starts_with(".goutputstream") || low.starts_with(".env.") {
        return true;
    }
    if matches!(low.as_str(), ".env" | "id_rsa" | "id_ed25519") {
        return true;
    }
    [".crdownload", ".part", ".tmp", ".swp", ".swx", ".lock", ".pem", ".key", ".pfx", ".p12"]
        .iter()
        .any(|ext| low.ends_with(ext))
}

#[no_mangle]
pub extern "C" fn ultron_scan_proc_rss(
    limit: i32,
    out_pids: *mut i32,
    out_rss_mb: *mut f64,
    out_names_flat: *mut c_char,
) -> i32 {
    let Ok(entries) = fs::read_dir("/proc") else { return 0; };
    let mut rows: Vec<(i32, f64, String)> = Vec::with_capacity(128);
    for entry in entries.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<i32>().ok()).filter(|&p| p > 0) else {
            continue;
        };
        let Ok(statm) = fs::read_to_string(format!("/proc/{pid}/statm")) else { continue; };
        let Some(rss_pages) = statm.split_whitespace().nth(1).and_then(|v| v.parse::<f64>().ok()).filter(|&r| r > 0.0) else {
            continue;
        };
        let comm = fs::read_to_string(format!("/proc/{pid}/comm"))
            .map(|s| s.trim_end_matches(['\n', '\r']).to_string())
            .unwrap_or_else(|_| "unknown".to_string());
        rows.push((pid, (rss_pages * 4.0) / 1024.0, if comm.is_empty() { "unknown".into() } else { comm }));
    }
    rows.sort_by(|a, b| b.1.total_cmp(&a.1));
    let take = rows.len().min(limit.max(1) as usize);
    let mut names = if out_names_flat.is_null() {
        None
    } else {
        Some(unsafe { slice::from_raw_parts_mut(out_names_flat as *mut u8, take * 64) })
    };
    for (i, (pid, rss_mb, comm)) in rows.into_iter().take(take).enumerate() {
        if !out_pids.is_null() {
            unsafe { *out_pids.add(i) = pid; }
        }
        if !out_rss_mb.is_null() {
            unsafe { *out_rss_mb.add(i) = rss_mb; }
        }
        if let Some(ref mut buf) = names {
            let slot = &mut buf[i * 64..(i + 1) * 64];
            slot.fill(0);
            let bytes = comm.as_bytes();
            let cp = bytes.len().min(63);
            slot[..cp].copy_from_slice(&bytes[..cp]);
        }
    }
    take as i32
}

/// Drains non-blocking Linux kernel inotify fd into tab-separated records:
/// `wd\tmask\tis_dir\tkind\tname\n` (filtered cleanly against transient/sensitive names).
#[no_mangle]
pub extern "C" fn ultron_inotify_drain(fd: i32, out_buf: *mut u8, buf_cap: i32) -> i32 {
    if fd < 0 || out_buf.is_null() || buf_cap <= 0 {
        return 0;
    }
    let mut file = ManuallyDrop::new(unsafe { File::from_raw_fd(fd) });
    let mut raw = Vec::new();
    let mut tmp = [0u8; 65536];
    loop {
        match file.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == ErrorKind::WouldBlock => break,
            Err(_) => break,
        }
    }
    if raw.is_empty() {
        return 0;
    }

    let out = unsafe { slice::from_raw_parts_mut(out_buf, buf_cap as usize) };
    let mut written = 0usize;
    let mut pos = 0usize;
    while pos + 16 <= raw.len() {
        let wd = i32::from_ne_bytes(raw[pos..pos + 4].try_into().unwrap());
        let mask = u32::from_ne_bytes(raw[pos + 4..pos + 8].try_into().unwrap());
        let name_len = u32::from_ne_bytes(raw[pos + 12..pos + 16].try_into().unwrap()) as usize;
        pos += 16;
        if pos + name_len > raw.len() {
            break;
        }
        let name_slice = &raw[pos..pos + name_len];
        pos += name_len;
        let end = name_slice.iter().position(|&b| b == 0).unwrap_or(name_slice.len());
        let name_raw = String::from_utf8_lossy(&name_slice[..end]);
        let is_self_del = (mask & IN_DELETE_SELF) != 0;
        let is_dir = (mask & IN_ISDIR) != 0;

        let kind = if is_self_del {
            "self_del"
        } else if name_raw.is_empty() {
            continue;
        } else if is_dir {
            if (mask & (IN_CREATE | IN_MOVED_TO)) != 0 {
                "dir_add"
            } else if (mask & (IN_DELETE | IN_MOVED_FROM)) != 0 {
                "dir_del"
            } else {
                continue;
            }
        } else {
            if is_transient_or_sensitive(&name_raw) {
                continue;
            }
            if (mask & IN_CLOSE_WRITE) != 0 {
                "saved"
            } else if (mask & IN_MOVED_TO) != 0 {
                "moved_in"
            } else if (mask & (IN_DELETE | IN_MOVED_FROM)) != 0 {
                "deleted"
            } else if (mask & IN_CREATE) != 0 {
                "created"
            } else {
                continue;
            }
        };

        let safe_name = name_raw.replace(['\t', '\n', '\r'], " ");
        let line = format!("{wd}\t{mask}\t{}\t{kind}\t{safe_name}\n", if is_dir { 1 } else { 0 });
        let lb = line.as_bytes();
        if written + lb.len() > out.len() {
            break;
        }
        let _ = (&mut out[written..written + lb.len()]).write_all(lb);
        written += lb.len();
    }
    written as i32
}

/// Scans `/proc/<pid>/stat` and directory uid in Rust.
/// Writes `\n`-delimited lines `pid\trss_pages\ttotal_ticks\tuid\tcomm\n` to `out_buf`.
/// Returns bytes written, or `-(needed + 1)` if `out_cap` is too small.
#[no_mangle]
pub extern "C" fn ultron_scan_proc_full(out_buf: *mut u8, out_cap: i32) -> i32 {
    let Ok(entries) = fs::read_dir("/proc") else { return 0; };
    let mut out_str = String::with_capacity(65536);
    for entry in entries.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<i32>().ok()).filter(|&p| p > 0) else {
            continue;
        };
        let stat_path = format!("/proc/{pid}/stat");
        let Ok(stat_raw) = fs::read_to_string(&stat_path) else { continue; };
        let (Some(lp), Some(rp)) = (stat_raw.find('('), stat_raw.rfind(')')) else { continue; };
        if rp <= lp || rp + 2 > stat_raw.len() { continue; }
        let mut rest = stat_raw[rp + 2..].split_whitespace();
        let (mut utime, mut stime, mut rss_pages) = (0u64, 0u64, 0u64);
        let mut count = 0usize;
        for tok in &mut rest {
            match count {
                11 => utime = tok.parse().unwrap_or(0),
                12 => stime = tok.parse().unwrap_or(0),
                21 => { rss_pages = tok.parse().unwrap_or(0); count += 1; break; }
                _ => {}
            }
            count += 1;
        }
        if count < 22 { continue; }
        let uid = fs::metadata(entry.path()).map(|m| m.uid()).unwrap_or(u32::MAX);
        let comm: String = stat_raw[lp + 1..rp]
            .chars()
            .map(|c| if matches!(c, '\t' | '\n' | '\r') { ' ' } else { c })
            .collect();
        use std::fmt::Write as _;
        let _ = writeln!(out_str, "{pid}\t{rss_pages}\t{}\t{uid}\t{comm}", utime.saturating_add(stime));
    }
    let bytes = out_str.as_bytes();
    if out_buf.is_null() || bytes.len() >= out_cap.max(0) as usize {
        return -(bytes.len() as i32 + 1);
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, out_cap as usize) };
    dst[..bytes.len()].copy_from_slice(bytes);
    dst[bytes.len()] = 0;
    bytes.len() as i32
}

/// Scans `/proc/<pid>/cmdline` for `--remote-debugging-port=<port>` without JS/Node file churn.
#[no_mangle]
pub extern "C" fn ultron_scan_proc_debug_ports(out_ports: *mut i32, max_ports: i32) -> i32 {
    if out_ports.is_null() || max_ports <= 0 {
        return 0;
    }
    let Ok(entries) = fs::read_dir("/proc") else { return 0; };
    const NEEDLE: &[u8] = b"--remote-debugging-port=";
    let mut ports: Vec<i32> = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_name().to_str().is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())) {
            continue;
        }
        let Ok(cmd) = fs::read(entry.path().join("cmdline")) else { continue; };
        let mut i = 0usize;
        while i + NEEDLE.len() < cmd.len() {
            if let Some(pos) = cmd[i..].windows(NEEDLE.len()).position(|w| w == NEEDLE) {
                let start = i + pos + NEEDLE.len();
                let digits_len = cmd[start..].iter().take(5).take_while(|b| b.is_ascii_digit()).count();
                if digits_len >= 2 {
                    if let Ok(port) = std::str::from_utf8(&cmd[start..start + digits_len]).unwrap_or("").parse::<i32>() {
                        if (1..=65535).contains(&port) && !ports.contains(&port) {
                            ports.push(port);
                            if ports.len() >= max_ports as usize {
                                let dst = unsafe { slice::from_raw_parts_mut(out_ports, ports.len()) };
                                dst.copy_from_slice(&ports);
                                return ports.len() as i32;
                            }
                        }
                    }
                }
                i = start;
            } else {
                break;
            }
        }
    }
    let take = ports.len().min(max_ports as usize);
    unsafe { slice::from_raw_parts_mut(out_ports, take) }.copy_from_slice(&ports[..take]);
    take as i32
}
