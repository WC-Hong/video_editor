//! 前端呼叫的 Tauri command。Rust 不保存編輯狀態（ADR 0002），只負責讀取素材、合成畫面和混音。

use crate::asset::{self, AssetInfo, Thumbnailer};
use crate::audio::SAMPLE_RATE;
use crate::compose::TimelineSnapshot;
use crate::display::Area;
use crate::export::{self, ExportRequest};
use crate::clip_images::ClipImages;
use crate::job::{Job, Outcome};
use crate::jpeg::JpegEncoder;
use crate::lut::{self, LutStatus};
use crate::mix::AudioMixer;
use crate::preview::Preview;
use crate::project::{self, ResolvedLocation, SavedLocation};
use crate::reverse::ReverseCache;

use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, Response};
use windows::Win32::Foundation::HWND;

/// 素材庫卡片用的縮圖高度
const CARD_THUMBNAIL_HEIGHT: u32 = 90;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedAsset {
    #[serde(flatten)]
    info: AssetInfo,
    /// 第一幀縮圖（JPEG data URL）
    thumbnail: String,
}

fn jpeg_data_url(jpeg: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg))
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("背景工作失敗：{e}"))?
}

/// 讀取素材：時長、原始寬高、第一幀縮圖。不支援的檔案回傳錯誤訊息。
#[tauri::command]
pub async fn load_asset(path: PathBuf) -> Result<LoadedAsset, String> {
    blocking(move || {
        let info = asset::probe_asset(&path)?;
        let image = Thumbnailer::open(&path, CARD_THUMBNAIL_HEIGHT)?.at(0.0)?;
        let thumbnail = JpegEncoder::default().encode(&image)?;
        Ok(LoadedAsset { info, thumbnail: jpeg_data_url(&thumbnail) })
    })
    .await
}

type ClipImagesState = Arc<ClipImages>;

/// 素材在一組時間點（秒）的縮圖，給片段的幀圖使用，全部完成或取消後才回傳。
/// `on_ready` 會收到第幾個時間點和縮圖（JPEG data URL）。`request` 是用來取消的編號，不能重複。
#[tauri::command]
pub async fn asset_thumbnails(
    state: tauri::State<'_, ClipImagesState>,
    request: u32,
    path: PathBuf,
    times: Vec<f64>,
    height: u32,
    on_ready: Channel<(usize, String)>,
) -> Result<(), String> {
    let images = state.inner().clone();
    images.begin(request);
    blocking(move || {
        let result = images.thumbnails(request, &path, &times, height.clamp(8, 360), |i, jpeg| {
            let _ = on_ready.send((i, jpeg_data_url(jpeg)));
        });
        images.cancel(request);
        result
    })
    .await
}

/// 不再需要這些縮圖，還沒產生的就不用做了。
#[tauri::command]
pub fn cancel_thumbnails(state: tauri::State<'_, ClipImagesState>, request: u32) {
    state.cancel(request);
}

/// 播放時暫停產生幀圖和波形。
#[tauri::command]
pub fn pause_clip_images(state: tauri::State<'_, ClipImagesState>, paused: bool) {
    state.set_playing(paused);
}

/// 素材的波形：每 1/100 秒一個 byte 的最大音量。沒有聲音的素材回傳錯誤訊息。
#[tauri::command]
pub async fn asset_waveform(state: tauri::State<'_, ClipImagesState>, path: PathBuf) -> Result<Response, String> {
    let images = state.inner().clone();
    blocking(move || Ok(Response::new(images.waveform(&path)?))).await
}

/// 預覽的狀態：目前的快照、解碼器快取和顯示畫面的地方。
pub type PreviewState = Arc<Mutex<Preview>>;

/// 編輯區資料改變時，前端把快照傳過來，之後合成畫面都以它為準。
#[tauri::command]
pub async fn set_timeline(state: tauri::State<'_, PreviewState>, snapshot: TimelineSnapshot) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        state.lock().map_err(|_| "預覽狀態損壞".to_string())?.set_timeline(snapshot);
        Ok(())
    })
    .await
}

/// 合成時間點 `time`（秒）的預覽畫面，直接顯示在視窗的 `area`，顯示後才回傳。
#[tauri::command]
pub async fn show_frame(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, PreviewState>,
    time: f64,
    playing: bool,
    area: Area,
) -> Result<(), String> {
    let state = state.inner().clone();
    // 視窗的 handle 只是一個編號，換執行緒時用整數傳過去
    let handle = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    blocking(move || {
        let mut preview = state.lock().map_err(|_| "預覽狀態損壞".to_string())?;
        preview.show(HWND(handle as _), area, time, playing)
    })
    .await
}

/// 混音的狀態。和畫面分開上鎖，畫面解碼慢的時候聲音仍然拿得到。
pub type AudioState = Arc<Mutex<AudioMixer>>;

/// 一次最多混合幾秒的聲音
const MAX_MIX_SECONDS: u32 = 10;

/// 和 `set_timeline` 相同，但是給混音使用。分成兩個 command，更新聲音時才不用等正在合成的畫面。
#[tauri::command]
pub async fn set_audio_timeline(state: tauri::State<'_, AudioState>, snapshot: TimelineSnapshot) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        state.lock().map_err(|_| "混音狀態損壞".to_string())?.set_timeline(snapshot);
        Ok(())
    })
    .await
}

/// 混合從 `start_frame` 開始的 `frames` 個取樣點（48 kHz），回傳交錯的雙聲道 f32（little-endian）。
#[tauri::command]
pub async fn mix_audio(state: tauri::State<'_, AudioState>, start_frame: i64, frames: u32) -> Result<Response, String> {
    let state = state.inner().clone();
    blocking(move || {
        let mut mixer = state.lock().map_err(|_| "混音狀態損壞".to_string())?;
        let samples = mixer.mix(start_frame, frames.min(MAX_MIX_SECONDS * SAMPLE_RATE) as usize);
        Ok(Response::new(samples.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<u8>>()))
    })
    .await
}

/// 正在進行的匯出
#[derive(Default)]
pub struct ExportState(Job);

/// 匯出影片，完成或取消後才回傳。`on_progress` 會收到 0~1 的進度。
#[tauri::command]
pub async fn export_video(
    state: tauri::State<'_, ExportState>,
    request: ExportRequest,
    on_progress: Channel<f64>,
) -> Result<Outcome, String> {
    let cancelled = state.0.begin().ok_or("正在匯出另一個影片")?;
    let result = blocking(move || {
        export::run(request, &cancelled, |progress| {
            // 視窗已經關閉時沒有人收，不影響匯出
            let _ = on_progress.send(progress);
        })
    })
    .await;
    state.0.end();
    result
}

/// 取消正在進行的匯出；`export_video` 會在停止並刪掉暫存檔後回傳。
#[tauri::command]
pub fn cancel_export(state: tauri::State<'_, ExportState>) {
    state.0.cancel();
}

/// 倒放檔，以及正在產生的那一個
pub struct ReverseState {
    cache: ReverseCache,
    job: Job,
}

impl ReverseState {
    pub fn new(cache: ReverseCache) -> Self {
        Self { cache, job: Job::default() }
    }
}

/// 涵蓋素材 `start`～`end`（秒）的倒放檔的範圍，可以直接使用；沒有時是 null。
#[tauri::command]
pub async fn find_reverse(
    state: tauri::State<'_, ReverseState>,
    path: PathBuf,
    start: f64,
    end: f64,
) -> Result<Option<(f64, f64)>, String> {
    let cache = state.cache.clone();
    blocking(move || Ok(cache.find(&path, start, end).map(|file| (file.start, file.end)))).await
}

/// 產生素材 `start`～`end`（秒）的倒放檔，完成或取消後才回傳。`on_progress` 會收到 0~1 的進度。
#[tauri::command]
pub async fn prepare_reverse(
    state: tauri::State<'_, ReverseState>,
    path: PathBuf,
    start: f64,
    end: f64,
    on_progress: Channel<f64>,
) -> Result<Outcome, String> {
    let cancelled = state.job.begin().ok_or("正在處理另一個倒放")?;
    let cache = state.cache.clone();
    let result = blocking(move || {
        cache.prepare(&path, start, end, &cancelled, |progress| {
            let _ = on_progress.send(progress);
        })
    })
    .await;
    state.job.end();
    result
}

/// 取消正在產生的倒放檔；`prepare_reverse` 會在停止並刪掉暫存檔後回傳。
#[tauri::command]
pub fn cancel_reverse(state: tauri::State<'_, ReverseState>) {
    state.job.cancel();
}

/// 檢查 LUT 是不是可以使用的 `.cube`。
#[tauri::command]
pub async fn check_lut(path: String) -> Result<LutStatus, String> {
    blocking(move || Ok(lut::check(&path))).await
}

/// 每個檔案存不存在。
#[tauri::command]
pub async fn files_exist(paths: Vec<PathBuf>) -> Result<Vec<bool>, String> {
    blocking(move || Ok(paths.iter().map(|p| p.is_file()).collect())).await
}

/// 雙擊專案檔啟動程式時，那個專案檔的位置；直接啟動時是 null。
#[tauri::command]
pub fn startup_project() -> Option<PathBuf> {
    project::from_args(std::env::args_os())
}

/// 讀取專案檔的內容，由前端解析。
#[tauri::command]
pub async fn read_project(path: PathBuf) -> Result<String, String> {
    blocking(move || project::read(&path)).await
}

/// 寫入前端產生的專案檔內容，取代原本的檔案。
#[tauri::command]
pub async fn write_project(path: PathBuf, contents: String) -> Result<(), String> {
    blocking(move || project::write(&path, &contents)).await
}

/// 修改專案檔的檔名（不含副檔名），回傳新的位置。同資料夾已有同名檔案，或名稱無效時回傳錯誤訊息。
#[tauri::command]
pub async fn rename_project(path: PathBuf, name: String) -> Result<PathBuf, String> {
    blocking(move || project::rename(&path, &name)).await
}

/// 每個檔案相對於專案檔所在資料夾的位置；沒有檔案或在不同磁碟時是 null。
#[tauri::command]
pub fn relative_paths(project: PathBuf, paths: Vec<Option<PathBuf>>) -> Vec<Option<String>> {
    paths.iter().map(|p| project::relative_path(&project, p.as_deref()?)).collect()
}

/// 開啟專案時，找出每個素材和 LUT 實際的位置。
#[tauri::command]
pub async fn resolve_files(project: PathBuf, files: Vec<SavedLocation>) -> Result<Vec<ResolvedLocation>, String> {
    blocking(move || Ok(files.iter().map(|f| project::resolve(&project, f)).collect())).await
}
