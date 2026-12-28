mod asset;
mod audio;
mod color;
mod commands;
mod compose;
mod export;
mod hwdecode;
mod image;
mod jpeg;
mod lut;
mod media;
mod mix;
mod project;
mod scale;
mod video;
mod waveform;
#[cfg(test)]
mod test_support;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let avformat_major = media::init_ffmpeg().unwrap_or_else(|e| panic!("{e}"));
    println!("FFmpeg 已載入（libavformat {avformat_major}）");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::PreviewState::default())
        .manage(commands::AudioState::default())
        .manage(commands::ExportState::default())
        .invoke_handler(tauri::generate_handler![
            commands::load_asset,
            commands::asset_thumbnails,
            commands::asset_waveform,
            commands::set_timeline,
            commands::render_frame,
            commands::set_audio_timeline,
            commands::mix_audio,
            commands::check_lut,
            commands::files_exist,
            commands::export_video,
            commands::cancel_export,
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
