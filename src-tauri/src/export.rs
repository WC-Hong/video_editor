//! 匯出影片：依前端傳來的快照，用和預覽相同的合成與混音邏輯產生一個影片檔（ADR 0001、0003）。
//! 使用自己的合成器和混音器，不影響預覽的狀態。

pub(crate) mod encode;
mod hevc_metadata;


use crate::compose::{Background, Compositor, Output, Reversing, TimelineSnapshot};
use crate::mix::AudioMixer;
use crate::job::Outcome;
use crate::power::FullSpeed;
use crate::temp_file::TempFile;
use encode::{AudioTrack, KEYFRAME_SECONDS, Muxer, VideoEncoder, VideoFormat, VideoTrack, video_encoders};
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};


#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoCodec {
    H264,
    Hevc,
    Av1,
    /// QuickTime 動畫：無損，而且可以有透明的部分
    Rle,
}

/// 輸出格式
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Container {
    Mp4,
    Mov,
}

/// 影片檔裡的聲音格式
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioCodec {
    Aac,
    Mp3,
    /// 沒有壓縮的 16-bit PCM，和 wav 檔的內容相同
    Wav,
    Flac,
}

/// 前端傳來的匯出設定。哪些組合相容由前端決定，不相容的會在開始時失敗。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    /// 要產生的檔案；已經存在時會被取代
    pub path: PathBuf,
    pub snapshot: TimelineSnapshot,
    /// 專案裡的素材，不能被匯出的檔案取代
    pub asset_paths: Vec<PathBuf>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// 影片的位元率（bit/s）；無損的影片編碼沒有
    pub video_bit_rate: Option<usize>,
    pub video_codec: VideoCodec,
    pub container: Container,
    pub audio_codec: AudioCodec,
}


/// 匯出整個編輯區：從 0 秒到最後一個片段結束。`progress` 收到的是 0~1。
/// `cancelled` 變成 true 時會盡快停止。
///
/// 先寫到同資料夾的暫存檔，成功後才取代 `path`。取消或失敗時刪掉暫存檔，原本的同名檔案不變。
pub fn run(
    request: ExportRequest,
    cancelled: &AtomicBool,
    progress: impl FnMut(f64),
) -> Result<Outcome, String> {
    run_with(&video_encoders(request.video_codec), request, cancelled, progress)
}

/// 使用 `encoders` 裡第一個能啟動的編碼器
fn run_with(
    encoders: &[VideoEncoder],
    request: ExportRequest,
    cancelled: &AtomicBool,
    progress: impl FnMut(f64),
) -> Result<Outcome, String> {
    if request.asset_paths.iter().any(|asset| same_file(asset, &request.path)) {
        return Err("匯出的檔案不能取代專案正在使用的素材，請換一個檔案名稱或位置".to_string());
    }
    let _full_speed = FullSpeed::request();
    let temp = TempFile::beside(&request.path)?;
    let result = write_video(encoders, &request, temp.path(), cancelled, progress);
    // 取消時會停在一半，這時的錯誤沒有意義
    if cancelled.load(Ordering::Relaxed) {
        return Ok(Outcome::Cancelled);
    }
    result?;
    temp.replace(&request.path)?;
    Ok(Outcome::Finished)
}

/// 寫出整個影片檔；`cancelled` 變成 true 時提早結束，留下不完整的檔案。
fn write_video(
    encoders: &[VideoEncoder],
    request: &ExportRequest,
    path: &Path,
    cancelled: &AtomicBool,
    mut progress: impl FnMut(f64),
) -> Result<(), String> {
    let duration = duration(&request.snapshot);
    if duration <= 0.0 {
        return Err("軌道上沒有片段".to_string());
    }
    let fps = f64::from(request.fps);
    // 減掉一點點，避免浮點誤差讓剛好整數幀的影片多出一幀
    let frames = ((duration * fps - 1e-6).ceil() as i64).max(1);

    let background = match request.video_codec {
        VideoCodec::Rle => Background::Transparent,
        _ => Background::Black,
    };
    // 倒放的片段從原始素材倒著讀，畫質才不會變差
    let mut compositor = Compositor::new(Output { width: request.width, height: request.height, background })
        .reversing(Reversing::Original { step: 1.0 / fps });
    compositor.set_timeline(request.snapshot.clone());
    let mut mixer = AudioMixer::default();
    mixer.set_timeline(request.snapshot.clone());

    let container = match request.container {
        Container::Mp4 => "mp4",
        Container::Mov => "mov",
    };
    let mut muxer = Muxer::create(path, container, cancelled)?;
    let format = VideoFormat {
        width: request.width,
        height: request.height,
        fps: request.fps,
        bit_rate: request.video_bit_rate,
        gop: request.fps * KEYFRAME_SECONDS,
        // Apple 的播放器只認得 hvc1，FFmpeg 預設是 hev1
        codec_tag: (request.video_codec == VideoCodec::Hevc).then_some(*b"hvc1"),
    };
    let mut video = VideoTrack::open(&mut muxer, encoders, &format)?;
    let mut audio = AudioTrack::open(&mut muxer, request.audio_codec, duration)?;
    muxer.write_header()?;
    for frame in 0..frames {
        muxer.check_cancelled()?;
        // 聲音和畫面交錯寫入，播放器才不用在檔案裡來回讀取
        let end = (frame + 1) as f64 / fps;
        video.write(&mut muxer, &mut compositor, frame as f64 / fps)?;
        audio.write_until(&mut muxer, &mut mixer, end)?;
        progress((end / duration).min(1.0));
    }
    video.finish(&mut muxer)?;
    audio.finish(&mut muxer, &mut mixer)?;
    muxer.finish()
}

/// 最後一個片段的結尾（秒）
fn duration(snapshot: &TimelineSnapshot) -> f64 {
    snapshot.tracks.iter().flat_map(|t| &t.clips).fold(0.0, |end, c| end.max(c.start + c.duration))
}

/// 兩個路徑是不是同一個檔案。Windows 的路徑不分大小寫，也可能有不同的寫法。
fn same_file(a: &Path, b: &Path) -> bool {
    let same_text = a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase();
    same_text || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

#[cfg(test)]
mod tests;
