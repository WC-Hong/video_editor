//! 從後面往前讀取影片。影片只能從關鍵影格往後解碼，所以一次解碼一段，再倒著交出去。

use crate::hwdecode;
use crate::video::{DecodedFrame, VideoSource};
use ffmpeg_next::frame;
use std::collections::VecDeque;
use std::sync::Arc;

/// 記住的畫面最多佔用多少記憶體
const BUFFER_BYTES: usize = 768 * 1024 * 1024;
/// 一段最少和最多幾幀。太少時每一段都要從關鍵影格重新解碼，會很慢
const FRAMES: std::ops::RangeInclusive<usize> = 4..=120;
/// 倒放時往前一點點，才會落在時間點之前的那一幀（秒）。要和前端的 timeline.ts 一致
pub const REVERSE_OFFSET: f64 = 0.0012;

/// 解出來的畫面要變成什麼樣子才記住
type Convert = Box<dyn FnMut(&frame::Video) -> Result<frame::Video, String> + Send>;

pub struct BackwardReader {
    source: VideoSource,
    /// 每次往前多久（秒）
    step: f64,
    /// 一段有幾幀
    capacity: usize,
    convert: Convert,
    /// 已經解碼的一段：要求的時間和那時的畫面，依時間排序
    frames: VecDeque<(f64, Arc<DecodedFrame>)>,
}

impl BackwardReader {
    /// 依序往前讀取，每次 `step` 秒。畫面放在記憶體裡，其他不變。
    pub fn new(source: VideoSource, step: f64) -> Self {
        // 10-bit、4:2:0 時每個像素 3 個 byte
        let bytes = source.width() as usize * source.height() as usize * 3;
        Self::converting(
            source,
            step,
            bytes,
            Box::new(|frame| if hwdecode::is_hardware(frame) { hwdecode::download(frame) } else { Ok(frame.clone()) }),
        )
    }

    /// 只記住 `convert` 之後的畫面，每一幀大約 `frame_bytes`。
    pub fn converting(source: VideoSource, step: f64, frame_bytes: usize, convert: Convert) -> Self {
        let capacity = (BUFFER_BYTES / frame_bytes.max(1)).clamp(*FRAMES.start(), *FRAMES.end());
        Self { source, step, capacity, convert, frames: VecDeque::new() }
    }

    pub fn size(&self) -> (u32, u32) {
        (self.source.width(), self.source.height())
    }

    /// 素材時間 `time`（秒）的畫面。每次比上一次早 `step` 時最快。
    pub fn frame_at(&mut self, time: f64) -> Result<&DecodedFrame, String> {
        let same = |t: f64| (t - time).abs() < 1e-4;
        if !self.frames.iter().any(|(t, _)| same(*t)) {
            self.fill(time)?;
        }
        let found = self.frames.iter().find(|(t, _)| same(*t));
        found.map(|(_, frame)| &**frame).ok_or_else(|| format!("{time:.3} 秒沒有可用的畫面"))
    }

    /// 解碼 `time` 和它之前的一段
    fn fill(&mut self, time: f64) -> Result<(), String> {
        self.frames.clear();
        let count = (1..self.capacity).take_while(|&k| time - k as f64 * self.step >= 0.0).count();
        for k in (0..=count).rev() {
            let time = time - k as f64 * self.step;
            let frame = self.source.frame_at(time)?;
            // 素材的 fps 比較低時，好幾個時間點是同一幀
            let frame = match self.frames.back() {
                Some((_, last)) if last.id == frame.id => last.clone(),
                _ => Arc::new(frame.with((self.convert)(&frame.frame)?)),
            };
            self.frames.push_back((time, frame));
        }
        Ok(())
    }
}
