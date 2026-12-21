use std::slice;

fn json_escape(s: &str, max_len: usize) -> String {
    let mut out = String::with_capacity(s.len().min(max_len) + 4);
    for (idx, ch) in s.chars().enumerate() {
        if idx >= max_len { break; }
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' | '\r' => out.push(' '),
            '\t' => out.push(' '),
            c if (c as u32) < 0x20 => {}
            c => out.push(c),
        }
    }
    out
}

fn write_out(json: String, out_buf: *mut u8, cap: i32) -> i32 {
    if out_buf.is_null() || cap <= 0 {
        return 0;
    }
    let b = json.as_bytes();
    if b.len() >= cap as usize {
        return 0;
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, cap as usize) };
    dst[..b.len()].copy_from_slice(b);
    dst[b.len()] = 0;
    b.len() as i32
}

fn parse_dbus_strings(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut res = Vec::new();
    let mut i = 0usize;
    while i + 8 < bytes.len() {
        if bytes[i..].starts_with(b"string \"") {
            i += 8;
            let mut s = String::new();
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    match bytes[i + 1] {
                        b'"' => { s.push('"'); i += 2; continue; }
                        b'n' => { s.push(' '); i += 2; continue; }
                        other => { s.push(other as char); i += 2; continue; }
                    }
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                if let Ok(ch_str) = std::str::from_utf8(&bytes[i..i + 1]) {
                    s.push_str(ch_str);
                    i += 1;
                } else {
                    // Multi-byte UTF-8
                    let rem = &bytes[i..];
                    let valid = match std::str::from_utf8(rem) {
                        Ok(valid_s) => valid_s,
                        Err(e) => std::str::from_utf8(&rem[..e.valid_up_to()]).unwrap_or(""),
                    };
                    if let Some(ch) = valid.chars().next() {
                        s.push(ch);
                        i += ch.len_utf8();
                    } else {
                        i += 1;
                    }
                }
            }
            res.push(s.trim().to_string());
        } else {
            i += 1;
        }
    }
    res
}

fn contains_any_ci(hay: &str, keys: &[&str]) -> bool {
    let low = hay.to_ascii_lowercase();
    keys.iter().any(|k| low.contains(k))
}

#[no_mangle]
pub extern "C" fn ultron_parse_os_event(
    kind_code: i32,
    raw_utf8: *const u8,
    raw_len: i32,
    out_buf: *mut u8,
    buf_cap: i32,
) -> i32 {
    if raw_utf8.is_null() || raw_len <= 0 {
        return 0;
    }
    let text = String::from_utf8_lossy(unsafe { slice::from_raw_parts(raw_utf8, raw_len as usize) });
    match kind_code {
        // 1: D-Bus Notify block
        1 => {
            if !text.contains("member=Notify") { return 0; }
            let strings = parse_dbus_strings(&text);
            let app_name = strings.first().map(|s| s.as_str()).filter(|s| !s.is_empty()).unwrap_or("unknown");
            let summary = strings.get(2).filter(|s| !s.is_empty()).or_else(|| strings.get(1)).map(|s| s.as_str()).unwrap_or("");
            let body = strings.get(3).map(|s| s.as_str()).unwrap_or("");
            if summary.is_empty() && body.is_empty() { return 0; }
            let combined = format!("{app_name} {summary} {body}");
            let priority = if contains_any_ci(&combined, &["battery", "critical", "security", "error", "fail", "call", "alarm", "otp", "verification"]) {
                "high"
            } else {
                "normal"
            };
            let json = format!(
                "{{\"appName\":\"{}\",\"summary\":\"{}\",\"body\":\"{}\",\"priority\":\"{}\"}}",
                json_escape(app_name, 80),
                json_escape(summary, 180),
                json_escape(body, 320),
                priority
            );
            write_out(json, out_buf, buf_cap)
        }
        // 2: udev USB block
        2 => {
            let (mut action, mut devtype, mut vendor, mut model, mut devname) = ("", "", "", "", "");
            for line in text.lines() {
                if let Some((k, v)) = line.split_once('=') {
                    let (kt, vt) = (k.trim(), v.trim());
                    match kt {
                        "ACTION" => action = vt,
                        "DEVTYPE" => devtype = vt,
                        "ID_VENDOR_FROM_DATABASE" => vendor = vt,
                        "ID_VENDOR" if vendor.is_empty() => vendor = vt,
                        "ID_MODEL_FROM_DATABASE" => model = vt,
                        "ID_MODEL" if model.is_empty() => model = vt,
                        "PRODUCT" if model.is_empty() => model = vt,
                        "DEVNAME" => devname = vt,
                        "DEVPATH" if devname.is_empty() => devname = vt,
                        _ => {}
                    }
                }
            }
            let act_low = action.to_ascii_lowercase();
            if act_low != "add" && act_low != "remove" { return 0; }
            if !devtype.is_empty() && devtype != "usb_device" { return 0; }
            let v_clean = if vendor.is_empty() { "USB".to_string() } else { vendor.replace('_', " ") };
            let m_clean = if model.is_empty() { "Device".to_string() } else { model.replace('_', " ") };
            let json = format!(
                "{{\"action\":\"{}\",\"vendor\":\"{}\",\"model\":\"{}\",\"devPath\":\"{}\",\"priority\":\"normal\"}}",
                act_low,
                json_escape(&v_clean, 80),
                json_escape(&m_clean, 120),
                json_escape(devname, 160)
            );
            write_out(json, out_buf, buf_cap)
        }
        // 3: UPower battery block
        3 => {
            if !text.contains("UPower") && !text.contains("Percentage") && !text.contains("OnBattery") {
                return 0;
            }
            let mut percent: Option<i64> = None;
            if let Some(idx) = text.find("\"Percentage\"") {
                if let Some(didx) = text[idx..].find("double") {
                    let after = text[idx + didx + 6..].trim_start();
                    let tok: String = after.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
                    if let Ok(v) = tok.parse::<f64>() {
                        percent = Some(v.round() as i64);
                    }
                }
            }
            let mut on_battery: Option<bool> = None;
            if let Some(idx) = text.find("\"OnBattery\"") {
                if let Some(bidx) = text[idx..].find("boolean") {
                    let after = text[idx + bidx + 7..].trim_start();
                    if after.starts_with("true") { on_battery = Some(true); }
                    else if after.starts_with("false") { on_battery = Some(false); }
                }
            }
            if percent.is_none() && on_battery.is_none() { return 0; }
            let priority = match percent {
                Some(p) if p <= 15 => "critical",
                Some(p) if p <= 25 => "high",
                _ => "normal"
            };
            let p_str = percent.map(|p| p.to_string()).unwrap_or_else(|| "null".into());
            let b_str = on_battery.map(|b| b.to_string()).unwrap_or_else(|| "null".into());
            let json = format!("{{\"percent\":{p_str},\"onBattery\":{b_str},\"priority\":\"{priority}\"}}");
            write_out(json, out_buf, buf_cap)
        }
        _ => 0,
    }
}
