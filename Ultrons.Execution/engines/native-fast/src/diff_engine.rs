use std::fmt::Write as _;
use std::slice;

fn split_owned(s: &str) -> Vec<String> {
    if s.is_empty() {
        return Vec::new();
    }
    let norm = s.replace("\r\n", "\n");
    let mut lines: Vec<String> = norm.split('\n').map(|x| x.to_string()).collect();
    if lines.last().map(|x| x.is_empty()) == Some(true) {
        lines.pop();
    }
    lines
}

#[derive(Clone, Copy)]
enum OpKind { Same, Del, Add }

fn lcs_ops(a: &[String], b: &[String]) -> Vec<(OpKind, usize)> {
    let (n, m) = (a.len(), b.len());
    if n * m > 1_200_000 {
        let mut start = 0usize;
        while start < n && start < m && a[start] == b[start] { start += 1; }
        let (mut end_a, mut end_b) = (n as isize - 1, m as isize - 1);
        while end_a >= start as isize && end_b >= start as isize && a[end_a as usize] == b[end_b as usize] {
            end_a -= 1;
            end_b -= 1;
        }
        let mut ops = Vec::with_capacity(n + m);
        for i in 0..start { ops.push((OpKind::Same, i)); }
        for i in start as isize..=end_a { ops.push((OpKind::Del, i as usize)); }
        for j in start as isize..=end_b { ops.push((OpKind::Add, j as usize)); }
        let (mut ia, mut ib) = ((end_a + 1) as usize, (end_b + 1) as usize);
        while ia < n && ib < m { ops.push((OpKind::Same, ia)); ia += 1; ib += 1; }
        return ops;
    }

    let stride = m + 1;
    let mut dp = vec![0u32; (n + 1) * stride];
    for i in (0..n).rev() {
        let row = i * stride;
        let next_row = (i + 1) * stride;
        for j in (0..m).rev() {
            dp[row + j] = if a[i] == b[j] {
                dp[next_row + j + 1] + 1
            } else {
                dp[next_row + j].max(dp[row + j + 1])
            };
        }
    }
    let mut ops = Vec::with_capacity(n + m);
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if a[i] == b[j] {
            ops.push((OpKind::Same, i));
            i += 1; j += 1;
        } else if dp[(i + 1) * stride + j] >= dp[i * stride + j + 1] {
            ops.push((OpKind::Del, i));
            i += 1;
        } else {
            ops.push((OpKind::Add, j));
            j += 1;
        }
    }
    while i < n { ops.push((OpKind::Del, i)); i += 1; }
    while j < m { ops.push((OpKind::Add, j)); j += 1; }
    ops
}

/// Computes unified diff matching Ultrons.Execution/tools/diff.mjs format.
/// Returns written bytes on success, 0 if unchanged, or -(needed_len) if out_buf too small.
#[no_mangle]
pub extern "C" fn ultron_unified_diff(
    orig_utf8: *const u8,
    orig_len: i32,
    is_new_file: i32,
    prop_utf8: *const u8,
    prop_len: i32,
    path_utf8: *const u8,
    path_len: i32,
    context_lines: i32,
    out_buf: *mut u8,
    out_cap: i32,
    out_added: *mut i32,
    out_removed: *mut i32,
) -> i32 {
    let orig = if is_new_file != 0 || orig_utf8.is_null() || orig_len <= 0 {
        ""
    } else {
        std::str::from_utf8(unsafe { slice::from_raw_parts(orig_utf8, orig_len as usize) }).unwrap_or("")
    };
    let prop = if prop_utf8.is_null() || prop_len <= 0 {
        ""
    } else {
        std::str::from_utf8(unsafe { slice::from_raw_parts(prop_utf8, prop_len as usize) }).unwrap_or("")
    };
    let file_path = if path_utf8.is_null() || path_len <= 0 {
        "file"
    } else {
        std::str::from_utf8(unsafe { slice::from_raw_parts(path_utf8, path_len as usize) }).unwrap_or("file")
    };

    let a = if is_new_file != 0 { Vec::new() } else { split_owned(orig) };
    let b = split_owned(prop);
    let ops = lcs_ops(&a, &b);

    let (mut added, mut removed) = (0i32, 0i32);
    let mut changed = Vec::new();
    for (idx, (kind, _)) in ops.iter().enumerate() {
        match kind {
            OpKind::Add => { added += 1; changed.push(idx); }
            OpKind::Del => { removed += 1; changed.push(idx); }
            OpKind::Same => {}
        }
    }
    unsafe {
        if !out_added.is_null() { *out_added = added; }
        if !out_removed.is_null() { *out_removed = removed; }
    }
    if changed.is_empty() && is_new_file == 0 {
        return 0;
    }

    let ctx = context_lines.max(0) as usize;
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for idx in changed {
        let start = idx.saturating_sub(ctx);
        let end = (idx + ctx).min(ops.len().saturating_sub(1));
        if let Some(last) = ranges.last_mut() {
            if start <= last.1 + 1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        ranges.push((start, end));
    }

    let mut out = String::with_capacity(orig.len().max(prop.len()) / 2 + 256);
    if is_new_file != 0 {
        let _ = writeln!(out, "--- /dev/null\n+++ b/{file_path}");
    } else {
        let _ = writeln!(out, "--- a/{file_path}\n+++ b/{file_path}");
    }
    for (_r_idx, (r_start, r_end)) in ranges.iter().enumerate() {
        let (mut old_count, mut new_count, mut cur_a, mut cur_b) = (0usize, 0usize, 0usize, 0usize);
        for (k, _) in &ops[..*r_start] {
            if !matches!(k, OpKind::Add) { cur_a += 1; }
            if !matches!(k, OpKind::Del) { cur_b += 1; }
        }
        let mut old_start = cur_a + 1;
        let mut new_start = cur_b + 1;
        let mut hunk = String::new();
        for (kind, line_idx) in &ops[*r_start..=*r_end] {
            match kind {
                OpKind::Same => {
                    old_count += 1; new_count += 1;
                    hunk.push(' '); hunk.push_str(&a[*line_idx]); hunk.push('\n');
                }
                OpKind::Del => {
                    old_count += 1;
                    hunk.push('-'); hunk.push_str(&a[*line_idx]); hunk.push('\n');
                }
                OpKind::Add => {
                    new_count += 1;
                    hunk.push('+'); hunk.push_str(&b[*line_idx]); hunk.push('\n');
                }
            }
        }
        if old_count == 0 { old_start = 0; }
        if new_count == 0 { new_start = 0; }
        let _ = writeln!(out, "@@ -{old_start},{old_count} +{new_start},{new_count} @@");
        out.push_str(&hunk);
    }
    if out.ends_with('\n') { out.pop(); }

    let bytes = out.as_bytes();
    if out_buf.is_null() || bytes.len() >= out_cap.max(0) as usize {
        return -(bytes.len() as i32 + 1);
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, out_cap as usize) };
    dst[..bytes.len()].copy_from_slice(bytes);
    dst[bytes.len()] = 0;
    bytes.len() as i32
}
