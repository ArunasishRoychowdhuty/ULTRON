use std::slice;

const PA_VOLUME_NORM: f64 = 65536.0;

#[no_mangle]
pub extern "C" fn ultron_audio_frame_stats(
    pcm_s16le: *const u8,
    byte_len: i32,
    out_rms: *mut f64,
    out_peak: *mut f64,
    out_dbfs: *mut f64,
    out_zcr: *mut f64,
) {
    let count = (byte_len / 2).max(0) as usize;
    if pcm_s16le.is_null() || count == 0 {
        unsafe {
            if !out_rms.is_null() { *out_rms = 0.0; }
            if !out_peak.is_null() { *out_peak = 0.0; }
            if !out_dbfs.is_null() { *out_dbfs = -96.0; }
            if !out_zcr.is_null() { *out_zcr = 0.0; }
        }
        return;
    }
    let bytes = unsafe { slice::from_raw_parts(pcm_s16le, count * 2) };
    let mut sq_sum = 0.0f64;
    let mut peak = 0i32;
    let mut zc = 0usize;
    let mut prev = i16::from_le_bytes([bytes[0], bytes[1]]) as i32;

    for pair in bytes.chunks_exact(2) {
        let s = i16::from_le_bytes([pair[0], pair[1]]) as i32;
        sq_sum += (s as f64) * (s as f64);
        let a = s.abs();
        if a > peak { peak = a; }
        if (s >= 0) != (prev >= 0) { zc += 1; }
        prev = s;
    }
    let rms = (sq_sum / count as f64).sqrt() / 32768.0;
    let peak_norm = (peak as f64) / 32768.0;
    let dbfs = ((20.0 * rms.max(1e-6).log10()) * 100.0).round() / 100.0;
    let zcr = (zc as f64) / (count.saturating_sub(1).max(1) as f64);

    unsafe {
        if !out_rms.is_null() { *out_rms = rms; }
        if !out_peak.is_null() { *out_peak = peak_norm; }
        if !out_dbfs.is_null() { *out_dbfs = dbfs; }
        if !out_zcr.is_null() { *out_zcr = zcr; }
    }
}

#[no_mangle]
pub extern "C" fn ultron_audio_spectrum_24(pcm_s16le: *const u8, byte_len: i32, out_24: *mut f64) {
    if out_24.is_null() {
        return;
    }
    let bands = unsafe { slice::from_raw_parts_mut(out_24, 24) };
    bands.fill(0.0);
    let count = (byte_len / 2).max(0) as usize;
    if pcm_s16le.is_null() || count == 0 {
        return;
    }
    let bytes = unsafe { slice::from_raw_parts(pcm_s16le, count * 2) };
    let step = (count / 24).max(1);
    for (i, slot) in bands.iter_mut().enumerate() {
        let start = i * step;
        let end = ((i + 1) * step).min(count);
        if start >= end {
            *slot = 0.0;
            continue;
        }
        let mut sq = 0.0f64;
        for pair in bytes[start * 2..end * 2].chunks_exact(2) {
            let s = i16::from_le_bytes([pair[0], pair[1]]) as f64;
            sq += s * s;
        }
        let rms = (sq / ((end - start) as f64)).sqrt() / 32768.0;
        *slot = ((rms * 4.0).min(1.0) * 1000.0).round() / 1000.0;
    }
}

#[no_mangle]
pub extern "C" fn ultron_pa_cvolume_percent(channels: u8, values: *const u32) -> i32 {
    if values.is_null() {
        return 0;
    }
    let ch = (channels as usize).clamp(1, 32);
    let vals = unsafe { slice::from_raw_parts(values, ch) };
    let sum: f64 = vals.iter().map(|&v| v as f64).sum();
    (((sum / ch as f64) / PA_VOLUME_NORM) * 100.0).round() as i32
}

#[no_mangle]
pub extern "C" fn ultron_pa_cvolume_raw(percent: f64) -> u32 {
    let clamped = percent.clamp(0.0, 150.0);
    ((clamped / 100.0) * PA_VOLUME_NORM).round() as u32
}
