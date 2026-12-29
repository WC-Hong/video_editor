mod asset;
mod audio;
mod backward;
mod cache;
mod clip_images;
mod color;
mod commands;
mod compose;
mod display;
mod export;
mod gpu;
mod hwdecode;
mod image;
mod job;
mod jpeg;
mod lut;
mod media;
mod mix;
mod power;
mod preview;
mod project;
mod reverse;
mod scale;
mod shape;
mod temp_file;
mod video;
mod waveform;
#[cfg(test)]
mod test_support;

use clip_images::ClipImages;
use mix::AudioMixer;
use preview::Preview;
use reverse::ReverseCache;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let avformat_major = media::init_ffmpeg().unwrap_or_else(|e| panic!("{e}"));
    println!("FFmpeg 已載入（libavformat {avformat_major}）");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())

        .manage(commands::ExportState::default())
        .setup(|app| {
            let reverse_cache = ReverseCache::new(app.path().app_cache_dir()?.join("reverse"));
            reverse_cache.remove_unused();
            app.manage::<commands::PreviewState>(Arc::new(Mutex::new(Preview::new(reverse_cache.clone()))));
            app.manage::<commands::AudioState>(Arc::new(Mutex::new(AudioMixer::for_preview(reverse_cache.clone()))));
            app.manage(commands::ReverseState::new(reverse_cache));
            app.manage(Arc::new(ClipImages::new(app.path().app_cache_dir()?.join("clip-images"))));
            // 影片在 WebView 的下面，預覽區要看得到它。視窗的背景仍是深色，
            // 改變大小時影片會慢一點點跟上，露出來的部分才不會閃白色
            for window in app.webview_windows().values() {
                let webview: &tauri::Webview = window.as_ref();
                webview.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)))?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_asset,
            commands::asset_thumbnails,
            commands::cancel_thumbnails,
            commands::pause_clip_images,
            commands::asset_waveform,
            commands::set_timeline,
            commands::show_frame,
            commands::set_audio_timeline,
            commands::mix_audio,
            commands::check_lut,
            commands::files_exist,
            commands::export_video,
            commands::cancel_export,
            commands::find_reverse,
            commands::prepare_reverse,
            commands::cancel_reverse,
            commands::startup_project,
            commands::read_project,
            commands::write_project,
            commands::rename_project,
            commands::relative_paths,
            commands::resolve_files,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
