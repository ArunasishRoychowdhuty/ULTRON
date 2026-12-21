use std::{collections::HashMap, slice};

const BILINGUAL_GROUPS: &[&[&str]] = &[
    &["job", "jobs", "career", "hiring", "vacancy", "role", "জব", "চাকরি", "চাকরী", "কাজ"],
    &["profile", "resume", "cv", "bio", "portfolio", "প্রোফাইল", "সিভি", "রেজুমে"],
    &["skill", "skills", "experience", "tech", "স্কিল", "দক্ষতা", "অভিজ্ঞতা"],
    &["browser", "web", "website", "chrome", "edge", "ব্রাউজার", "ওয়েব", "ওয়েব", "সাইট"],
    &["laptop", "pc", "computer", "windows", "system", "ল্যাপটপ", "পিসি", "কম্পিউটার", "উইন্ডোজ"],
    &["audio", "sound", "volume", "mic", "voice", "সাউন্ড", "ভলিউম", "শব্দ", "ভয়েস", "ভয়েস"],
    &["file", "folder", "document", "downloads", "desktop", "ফাইল", "ফোল্ডার", "ডকুমেন্ট"],
    &["memory", "remember", "note", "preference", "মেমরি", "মেমোরি", "মনে", "পছন্দ"],
];

#[inline]
fn is_word_char(c: char) -> bool {
    c.is_alphanumeric()
        || c == '_'
        || ('\u{0300}'..='\u{036F}').contains(&c)
        || ('\u{0900}'..='\u{09FF}').contains(&c)
        || ('\u{200C}'..='\u{200D}').contains(&c)
}

fn fill_sparse_vec(text: &str, vec: &mut HashMap<String, f64>) -> f64 {
    vec.clear();
    let lower = text.to_lowercase();
    let mut expanded = String::with_capacity(lower.len() + 64);
    expanded.push_str(&lower);
    for group in BILINGUAL_GROUPS {
        if group.iter().any(|term| lower.contains(term)) {
            for term in *group {
                expanded.push(' ');
                expanded.push_str(term);
            }
        }
    }
    for tok in expanded.split(|c: char| !is_word_char(c)) {
        let chars: Vec<char> = tok.chars().collect();
        if chars.len() < 2 {
            continue;
        }
        *vec.entry(format!("w:{tok}")).or_insert(0.0) += 2.0;
        if chars.len() >= 3 {
            for win in chars.windows(3) {
                let mut g = String::with_capacity(14);
                g.push_str("g:");
                for &ch in win {
                    g.push(ch);
                }
                *vec.entry(g).or_insert(0.0) += 0.6;
            }
        }
    }
    vec.values().map(|v| v * v).sum::<f64>()
}

#[inline]
fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut h: u32 = 2166136261;
    for &b in bytes {
        h ^= b as u32;
        h = h.wrapping_mul(16777619);
    }
    h
}

#[no_mangle]
pub extern "C" fn ultron_cosine_f32(a: *const f32, b: *const f32, dims: i32) -> f64 {
    if a.is_null() || b.is_null() || dims <= 0 {
        return 0.0;
    }
    let n = dims as usize;
    let (sa, sb) = unsafe { (slice::from_raw_parts(a, n), slice::from_raw_parts(b, n)) };
    let (mut dot, mut na, mut nb) = (0.0f64, 0.0f64, 0.0f64);
    for i in 0..n {
        let (x, y) = (sa[i] as f64, sb[i] as f64);
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if na <= 0.0 || nb <= 0.0 { 0.0 } else { dot / (na.sqrt() * nb.sqrt()) }
}

#[no_mangle]
pub extern "C" fn ultron_embed_128(utf8: *const u8, len: i32, out_128: *mut f32) {
    if out_128.is_null() {
        return;
    }
    let out = unsafe { slice::from_raw_parts_mut(out_128, 128) };
    out.fill(0.0);
    if utf8.is_null() || len <= 0 {
        return;
    }
    let raw = unsafe { slice::from_raw_parts(utf8, len as usize) };
    let lower: Vec<u8> = raw.iter().map(|&c| if c < 128 { c.to_ascii_lowercase() } else { c }).collect();

    for word in lower.split(|&b| b <= b' ' || matches!(b, b',' | b'.' | b':' | b';' | b'!' | b'?')) {
        if word.len() < 2 { continue; }
        let hw = fnv1a_32(word);
        out[(hw & 127) as usize] += if (hw >> 8) & 1 != 0 { 2.0 } else { -2.0 };
        for tri in word.windows(3) {
            let hg = fnv1a_32(tri);
            out[(hg & 127) as usize] += if (hg >> 8) & 1 != 0 { 0.6 } else { -0.6 };
        }
    }
    let norm: f64 = out.iter().map(|&v| (v as f64) * (v as f64)).sum();
    if norm > 0.0 {
        let inv = (1.0 / norm.sqrt()) as f32;
        for v in out.iter_mut() { *v *= inv; }
    }
}

#[no_mangle]
pub extern "C" fn ultron_batch_cosine_top_k(
    query: *const f32,
    matrix: *const f32,
    count: i32,
    dims: i32,
    min_score: f32,
    out_idx: *mut i32,
    out_scores: *mut f32,
    max_out: i32,
) -> i32 {
    if query.is_null() || matrix.is_null() || out_idx.is_null() || out_scores.is_null() || count <= 0 || dims <= 0 || max_out <= 0 {
        return 0;
    }
    let (n, d, cap) = (count as usize, dims as usize, max_out as usize);
    let q = unsafe { slice::from_raw_parts(query, d) };
    let mat = unsafe { slice::from_raw_parts(matrix, n * d) };

    let q_norm: f64 = q.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>().sqrt();
    if q_norm <= 0.0 {
        return 0;
    }

    let mut hits: Vec<(i32, f32)> = Vec::with_capacity(n.min(cap * 2));
    for row_idx in 0..n {
        let row = &mat[row_idx * d..(row_idx + 1) * d];
        let (mut dot, mut r_sq) = (0.0f64, 0.0f64);
        for j in 0..d {
            let x = q[j] as f64;
            let y = row[j] as f64;
            dot += x * y;
            r_sq += y * y;
        }
        if r_sq <= 0.0 { continue; }
        let sim = (dot / (q_norm * r_sq.sqrt())) as f32;
        if sim >= min_score {
            hits.push((row_idx as i32, sim));
        }
    }
    hits.sort_by(|a, b| b.1.total_cmp(&a.1));
    let take = hits.len().min(cap);
    unsafe {
        for i in 0..take {
            *out_idx.add(i) = hits[i].0;
            *out_scores.add(i) = hits[i].1;
        }
    }
    take as i32
}

/// Scores packed candidate documents (`[u32_le len][utf8 bytes]...`) against UTF-8 `query`
/// using exact bilingual word (2.0) + Unicode char-trigram (0.6) sparse cosine similarity.
#[no_mangle]
pub extern "C" fn ultron_sparse_trigram_top_k(
    q_utf8: *const u8,
    q_len: i32,
    docs_packed: *const u8,
    docs_packed_len: i32,
    min_score: f32,
    out_idx: *mut i32,
    out_scores: *mut f32,
    max_out: i32,
) -> i32 {
    if q_utf8.is_null() || docs_packed.is_null() || out_idx.is_null() || out_scores.is_null()
        || q_len <= 0 || docs_packed_len <= 4 || max_out <= 0
    {
        return 0;
    }
    let query = std::str::from_utf8(unsafe { slice::from_raw_parts(q_utf8, q_len as usize) }).unwrap_or("");
    let packed = unsafe { slice::from_raw_parts(docs_packed, docs_packed_len as usize) };

    let mut q_vec: HashMap<String, f64> = HashMap::with_capacity(64);
    let q_norm_sq = fill_sparse_vec(query, &mut q_vec);
    if q_vec.is_empty() || q_norm_sq <= 0.0 {
        return 0;
    }
    let q_norm = q_norm_sq.sqrt();
    let q_entries: Vec<(String, f64)> = q_vec.into_iter().collect();

    let mut d_vec: HashMap<String, f64> = HashMap::with_capacity(128);
    let mut hits: Vec<(i32, f32)> = Vec::new();
    let mut pos = 0usize;
    let mut idx = 0i32;

    while pos + 4 <= packed.len() {
        let len = u32::from_le_bytes(packed[pos..pos + 4].try_into().unwrap()) as usize;
        pos += 4;
        if pos + len > packed.len() {
            break;
        }
        if let Ok(doc) = std::str::from_utf8(&packed[pos..pos + len]) {
            let d_norm_sq = fill_sparse_vec(doc, &mut d_vec);
            if d_norm_sq > 0.0 {
                let mut dot = 0.0f64;
                for (k, qv) in &q_entries {
                    if let Some(dv) = d_vec.get(k) {
                        dot += qv * dv;
                    }
                }
                let sim = (dot / (q_norm * d_norm_sq.sqrt())) as f32;
                if sim >= min_score {
                    hits.push((idx, sim));
                }
            }
        }
        pos += len;
        idx += 1;
    }

    hits.sort_by(|a, b| b.1.total_cmp(&a.1));
    let take = hits.len().min(max_out as usize);
    unsafe {
        for i in 0..take {
            *out_idx.add(i) = hits[i].0;
            *out_scores.add(i) = hits[i].1;
        }
    }
    take as i32
}
