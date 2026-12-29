//! 計算素材的波形，給音軌片段顯示。

use crate::audio::{AudioSource, CHANNELS, SAMPLE_RATE};
use crate::video::VideoSource;
use std::path::Path;

/// 每秒幾個波形點，要和前端的 waveform.ts 一致
const PEAKS_PER_SECOND: usize = 100;
const FRAMES_PER_PEAK: usize = SAMPLE_RATE as usize / PEAKS_PER_SECOND;

/// 整個素材的波形：每個點是那 1/100 秒裡的最大音量，0 是無聲、255 是最大音量。
/// 用自己的解碼器，不會和預覽的畫面或聲音搶同一個鎖。每處理 1 秒之前會呼叫 `wait`，可以在裡面暫停。
pub fn peaks(path: &Path, mut wait: impl FnMut()) -> Result<Vec<u8>, String> {
    let count = (VideoSource::open(path)?.duration() * PEAKS_PER_SECOND as f64).ceil() as usize;
    let mut source = AudioSource::open(path)?.ok_or_else(|| format!("{}：沒有聲音", path.display()))?;

    // 一次解碼 1 秒，長影片也不會佔用大量記憶體
    let mut chunk = vec![0.0_f32; SAMPLE_RATE as usize * CHANNELS];
    let mut peaks = Vec::with_capacity(count);
    let mut start = 0;
    while peaks.len() < count {
        wait();
        chunk.fill(0.0);
        source.add_to(start, &mut chunk)?;
        start += i64::from(SAMPLE_RATE);
        peaks.extend(chunk.chunks(FRAMES_PER_PEAK * CHANNELS).map(|samples| {
            let peak = samples.iter().fold(0.0_f32, |max, s| max.max(s.abs()));
            (peak.min(1.0) * 255.0).round() as u8
        }));
    }
    peaks.truncate(count);
    Ok(peaks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::fixture;

    /// 頭尾之外的每個波形點都應該接近 `volume`（0~1）
    fn assert_volume(name: &str, volume: f64) {
        let peaks = peaks(&fixture(name), || {}).unwrap();
        assert!((195..=210).contains(&peaks.len()), "2 秒應該有約 200 個點，實際 {}", peaks.len());
        for (i, &peak) in peaks[5..190].iter().enumerate() {
            let actual = f64::from(peak) / 255.0;
            assert!((actual - volume).abs() < 0.05, "第 {} 點應該接近 {volume}，實際 {actual:.3}", i + 5);
        }
    }

    #[test]
    fn peaks_match_the_volume_of_the_asset() {
        assert_volume("tone_440_64x36_2s.mp4", 0.25);
        assert_volume("loud_440_64x36_2s.mp4", 0.8);
    }

    #[test]
    fn assets_without_audio_and_missing_files_are_errors() {
        assert!(peaks(&fixture("red_64x36_2s.mp4"), || {}).is_err());
        assert!(peaks(&fixture("does_not_exist.mp4"), || {}).is_err());
    }
}
