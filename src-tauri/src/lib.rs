mod media;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let avformat_major = media::init_ffmpeg().unwrap_or_else(|e| panic!("{e}"));
    println!("FFmpeg 已載入（libavformat {avformat_major}）");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
