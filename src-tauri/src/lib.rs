mod asset;
mod commands;
mod image;
mod jpeg;
mod media;
mod video;
#[cfg(test)]
mod test_support;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let avformat_major = media::init_ffmpeg().unwrap_or_else(|e| panic!("{e}"));
    println!("FFmpeg 已載入（libavformat {avformat_major}）");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::load_asset,
            commands::asset_thumbnails,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
