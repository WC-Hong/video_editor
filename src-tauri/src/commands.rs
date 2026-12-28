//! 前端呼叫的 Tauri command。Rust 不保存編輯狀態（ADR 0002），只負責讀取素材、合成畫面和混音。

use crate::asset::{self, AssetInfo};
use crate::audio::SAMPLE_RATE;
use crate::compose::TimelineSnapshot;
use crate::display::Area;
use crate::export::{self, ExportOutcome, ExportRequest};
use crate::image::RgbaImage;
use crate::jpeg::JpegEncoder;
use crate::lut::{self, LutStatus};
use crate::mix::AudioMixer;
use crate::preview::Preview;
use crate::project::{self, ResolvedLocation, SavedLocation};
use crate::waveform;
use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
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

fn jpeg_data_url(encoder: &mut JpegEncoder, image: &RgbaImage) -> Result<String, String> {
    let bytes = encoder.encode(image)?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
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
        let thumb = asset::thumbnails(&path, &[0.0], CARD_THUMBNAIL_HEIGHT)?;
        let thumbnail = jpeg_data_url(&mut JpegEncoder::default(), &thumb[0])?;
        Ok(LoadedAsset { info, thumbnail })
    })
    .await
}

/// 素材在一組時間點（秒）的縮圖（JPEG data URL），給片段的幀圖使用。
#[tauri::command]
pub async fn asset_thumbnails(path: PathBuf, times: Vec<f64>, height: u32) -> Result<Vec<String>, String> {
    blocking(move || {
        let images = asset::thumbnails(&path, &times, height.clamp(8, 360))?;
        let mut encoder = JpegEncoder::default();
        images.iter().map(|img| jpeg_data_url(&mut encoder, img)).collect()
    })
    .await
}

/// 素材的波形：每 1/100 秒一個 byte 的最大音量。沒有聲音的素材回傳錯誤訊息。
#[tauri::command]
pub async fn asset_waveform(path: PathBuf) -> Result<Response, String> {
    blocking(move || Ok(Response::new(waveform::peaks(&path)?))).await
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

/// 正在進行的匯出，設成 true 就會取消；沒有在匯出時是 None。同一時間只能匯出一個影片。
#[derive(Default)]
pub struct ExportState(Mutex<Option<Arc<AtomicBool>>>);

impl ExportState {
    fn current(&self) -> MutexGuard<'_, Option<Arc<AtomicBool>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// 匯出影片，完成或取消後才回傳。`on_progress` 會收到 0~1 的進度。
#[tauri::command]
pub async fn export_video(
    state: tauri::State<'_, ExportState>,
    request: ExportRequest,
    on_progress: Channel<f64>,
) -> Result<ExportOutcome, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut current = state.current();
        if current.is_some() {
            return Err("正在匯出另一個影片".to_string());
        }
        *current = Some(cancelled.clone());
    }
    let result = blocking(move || {
        export::run(request, &cancelled, |progress| {
            // 視窗已經關閉時沒有人收，不影響匯出
            let _ = on_progress.send(progress);
        })
    })
    .await;
    *state.current() = None;
    result
}

/// 取消正在進行的匯出；`export_video` 會在停止並刪掉暫存檔後回傳。
#[tauri::command]
pub fn cancel_export(state: tauri::State<'_, ExportState>) {
    if let Some(cancelled) = state.current().as_ref() {
        cancelled.store(true, Ordering::Relaxed);
    }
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
