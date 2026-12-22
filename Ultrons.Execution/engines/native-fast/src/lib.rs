pub mod atspi;
pub mod audio;
pub mod crypto;
pub mod diff_engine;
pub mod dl;
pub mod events;
pub mod fs_scan;
pub mod gio_dbus;
pub mod inotify_db;
pub mod json;
pub mod png_screen;
pub mod pulse;
pub mod sys_fs;
pub mod sys_hw;
pub mod uinput;
pub mod vector;

pub use audio::{
    ultron_audio_frame_stats,
    ultron_audio_spectrum_24,
    ultron_pa_cvolume_percent,
    ultron_pa_cvolume_raw,
};
pub use crypto::ultron_verify_audit_batch;
pub use diff_engine::ultron_unified_diff;
pub use events::ultron_parse_os_event;
pub use fs_scan::{ultron_list_user_dir, ultron_scan_desktop_apps, ultron_walk_code_files};
pub use sys_fs::{ultron_inotify_drain, ultron_scan_proc_debug_ports, ultron_scan_proc_full, ultron_scan_proc_rss};
pub use vector::{ultron_batch_cosine_top_k, ultron_cosine_f32, ultron_embed_128, ultron_sparse_trigram_top_k};
