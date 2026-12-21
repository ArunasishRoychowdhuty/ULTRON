use std::slice;

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64) * 8;
    msg.push(0x80);
    while (msg.len() % 64) != 56 { msg.push(0); }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in msg.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(temp1);
            d = c; c = b; b = a; a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a); h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c); h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e); h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g); h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn sha256_hex(data: &[u8]) -> [u8; 64] {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = sha256_bytes(data);
    let mut out = [0u8; 64];
    for (i, b) in digest.iter().enumerate() {
        out[i * 2] = HEX[(b >> 4) as usize];
        out[i * 2 + 1] = HEX[(b & 0xf) as usize];
    }
    out
}

fn read_u32_le(buf: &[u8], pos: &mut usize) -> Option<u32> {
    if *pos + 4 > buf.len() { return None; }
    let v = u32::from_le_bytes(buf[*pos..*pos + 4].try_into().ok()?);
    *pos += 4;
    Some(v)
}

/// Verifies length-framed audit rows:
/// Each entry: [u32 seq][u32 prev_len][prev][u32 entry_len][entry][u32 payload_len][payload]
/// Returns: >= 0 (count verified; updates out_head_buf with final hash), or -(seq) on mismatch (-1 on prev mismatch, out_reason=1/2).
#[no_mangle]
pub extern "C" fn ultron_verify_audit_batch(
    blob: *const u8,
    blob_len: i32,
    expected_prev_utf8: *const u8,
    expected_prev_len: i32,
    out_head_buf: *mut u8,
    out_head_cap: i32,
    out_head_len: *mut i32,
    out_reason_code: *mut i32,
) -> i64 {
    if blob.is_null() || blob_len < 0 || expected_prev_utf8.is_null() || expected_prev_len < 0 {
        return 0;
    }
    let buf = unsafe { slice::from_raw_parts(blob, blob_len as usize) };
    let mut expected_prev = unsafe { slice::from_raw_parts(expected_prev_utf8, expected_prev_len as usize) }.to_vec();
    let mut pos = 0usize;
    let mut count = 0i64;

    while pos < buf.len() {
        let Some(seq) = read_u32_le(buf, &mut pos) else { break; };
        let Some(prev_len) = read_u32_le(buf, &mut pos) else { break; };
        if pos + prev_len as usize > buf.len() { break; }
        let prev = &buf[pos..pos + prev_len as usize];
        pos += prev_len as usize;

        let Some(entry_len) = read_u32_le(buf, &mut pos) else { break; };
        if pos + entry_len as usize > buf.len() { break; }
        let entry = &buf[pos..pos + entry_len as usize];
        pos += entry_len as usize;

        let Some(payload_len) = read_u32_le(buf, &mut pos) else { break; };
        if pos + payload_len as usize > buf.len() { break; }
        let payload = &buf[pos..pos + payload_len as usize];
        pos += payload_len as usize;

        if prev != expected_prev.as_slice() {
            unsafe { if !out_reason_code.is_null() { *out_reason_code = 1; } }
            return -(seq as i64);
        }
        let hex = sha256_hex(payload);
        if entry != &hex[..] {
            unsafe { if !out_reason_code.is_null() { *out_reason_code = 2; } }
            return -(seq as i64);
        }
        expected_prev = entry.to_vec();
        count += 1;
    }

    if !out_head_buf.is_null() && expected_prev.len() <= out_head_cap.max(0) as usize {
        let dst = unsafe { slice::from_raw_parts_mut(out_head_buf, out_head_cap as usize) };
        dst[..expected_prev.len()].copy_from_slice(&expected_prev);
        unsafe { if !out_head_len.is_null() { *out_head_len = expected_prev.len() as i32; } }
    }
    count
}
