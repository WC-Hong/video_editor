//! 前端呼叫的 Tauri command。Rust 不保存編輯狀態（ADR 0002），只負責讀取素材和合成畫面。

use crate::asset::{self, AssetInfo};
use crate::image::RgbaImage;
use crate::jpeg::JpegEncoder;
use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;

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
