//! 倒放檔：把素材的一段倒過來編碼成 1080p、30 fps 的影片，預覽倒放的片段時才跟得上（ADR 0006）。
//! 匯出時不使用它，而是從原始素材倒著讀。

use crate::backward::{BackwardReader, REVERSE_OFFSET};
use crate::cache::{asset_key, touch};
use crate::export::encode::{Muxer, VideoEncoder, VideoFormat, VideoTrack};
use crate::export::temp_file::TempFile;
use crate::hwdecode;
use crate::job::Outcome;
use crate::scale::{self, Scaler};
use crate::video::VideoSource;
use ffmpeg_next::format::Pixel;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

const FPS: u32 = 30;
/// 短邊最多幾個像素，比較小的素材不放大
const MAX_SHORT_SIDE: u32 = 1080;
const BIT_RATE: usize = 30_000_000;
/// 幾幀一個關鍵影格。比匯出時密，跳到任何位置都很快
const GOP: u32 = 15;
/// 多久沒有使用就刪除
const UNUSED: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const EXTENSION: &str = "mkv";

/// 依序嘗試的編碼器，和匯出相同，但是都用 10-bit。最後的 FFV1 沒有大小的限制，一定能用
const ENCODERS: [VideoEncoder; 5] = [
    encoder("hevc_nvenc", Pixel::P010LE, &[("rc", "vbr")]),
    encoder("hevc_qsv", Pixel::P010LE, &[]),
    encoder("hevc_amf", Pixel::P010LE, &[]),
    CPU,
    encoder("ffv1", Pixel::YUV420P10LE, &[]),
];
const CPU: VideoEncoder = encoder("libsvtav1", Pixel::YUV420P10LE, &[("preset", "10")]);
/// 有透明的素材只能用這個
const ALPHA_ENCODERS: [VideoEncoder; 1] = [encoder("ffv1", Pixel::GBRAP10LE, &[])];

const fn encoder(
    name: &'static str,
    format: Pixel,
    options: &'static [(&'static str, &'static str)],
) -> VideoEncoder {
    VideoEncoder { name, format, options, multiple: 1 }
}

/// 一個倒放檔。從頭播放就是素材的 `end` 往前到 `start`（秒）
#[derive(Debug, Clone, PartialEq)]
pub struct ReverseFile {
    pub path: PathBuf,
    pub start: f64,
    pub end: f64,
    /// 原始素材的寬高
    pub size: (u32, u32),
}

/// 放倒放檔的資料夾。檔名記錄了素材、範圍和原始的寬高。
#[derive(Debug, Clone)]
pub struct ReverseCache {
    dir: PathBuf,
}

/// 範圍容許的誤差（秒）
const RANGE_TOLERANCE: f64 = 1e-4;

impl ReverseCache {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// 涵蓋素材 `start`～`end`（秒）的倒放檔；沒有時是 None。素材改變後，以前的不能再使用。
    pub fn find(&self, asset: &Path, start: f64, end: f64) -> Option<ReverseFile> {
        let key = asset_key(asset)?;
        let entries = fs::read_dir(&self.dir).ok()?;
        entries
            .filter_map(|entry| parse(&entry.ok()?.path(), &key))
            .find(|f| f.start <= start + RANGE_TOLERANCE && end <= f.end + RANGE_TOLERANCE)
            .inspect(|file| touch(&file.path))
    }

    /// 產生素材 `start`～`end`（秒）的倒放檔；已經有涵蓋它的就直接使用。`progress` 收到的是 0~1。
    /// `cancelled` 變成 true 時會盡快停止。取消或失敗時不會留下檔案。
    pub fn prepare(
        &self,
        asset: &Path,
        start: f64,
        end: f64,
        cancelled: &AtomicBool,
        progress: impl FnMut(f64),
    ) -> Result<Outcome, String> {
        self.prepare_with(&ENCODERS, asset, start, end, cancelled, progress)
    }

    fn prepare_with(
        &self,
        encoders: &[VideoEncoder],
        asset: &Path,
        start: f64,
        end: f64,
        cancelled: &AtomicBool,
        progress: impl FnMut(f64),
    ) -> Result<Outcome, String> {
        if self.find(asset, start, end).is_some() {
            return Ok(Outcome::Finished);
        }
        if !(start >= 0.0 && end > start) {
            return Err("倒放的範圍無效".to_string());
        }
        let source = VideoSource::open(asset)?;
        let key = asset_key(asset).ok_or_else(|| format!("{}：無法讀取", asset.display()))?;
        fs::create_dir_all(&self.dir).map_err(|e| format!("無法建立快取資料夾（{e}）"))?;
        let target = self.dir.join(file_name(&key, start, end, (source.width(), source.height())));
        let temp = TempFile::beside(&target)?;
        let result = write(encoders, source, (start, end), temp.path(), cancelled, progress);
        // 取消時會停在一半，這時的錯誤沒有意義
        if cancelled.load(Ordering::Relaxed) {
            return Ok(Outcome::Cancelled);
        }
        result?;
        temp.replace(&target)?;
        Ok(Outcome::Finished)
    }

    /// 刪除很久沒有使用的倒放檔，以及上次沒有正常結束而留下的暫存檔。只在啟動時呼叫。
    pub fn remove_unused(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let used = entry.metadata().and_then(|m| m.modified()).unwrap_or_else(|_| SystemTime::now());
            let old = used.elapsed().is_ok_and(|age| age > UNUSED);
            let is = |extension| path.extension().is_some_and(|e| e == extension);
            if is("tmp") || (is(EXTENSION) && old) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn file_name(key: &str, start: f64, end: f64, (width, height): (u32, u32)) -> String {
    let microseconds = |t: f64| (t * 1e6).round() as u64;
    format!("{key}_{}_{}_{width}x{height}.{EXTENSION}", microseconds(start), microseconds(end))
}

/// 從檔名讀出內容；不是這個素材的倒放檔時是 None
fn parse(path: &Path, key: &str) -> Option<ReverseFile> {
    if path.extension()? != EXTENSION {
        return None;
    }
    let rest = path.file_stem()?.to_str()?.strip_prefix(key)?.strip_prefix('_')?;
    let mut parts = rest.split('_');
    let mut time = || Some(parts.next()?.parse::<u64>().ok()? as f64 / 1e6);
    let (start, end) = (time()?, time()?);
    let (width, height) = parts.next()?.split_once('x')?;
    Some(ReverseFile { path: path.to_owned(), start, end, size: (width.parse().ok()?, height.parse().ok()?) })
}

/// 倒放檔的寬高，都是偶數
fn output_size((width, height): (u32, u32)) -> (u32, u32) {
    let scale = (f64::from(MAX_SHORT_SIDE) / f64::from(width.min(height).max(1))).min(1.0);
    let even = |side: u32| ((f64::from(side) * scale / 2.0).round() as u32 * 2).max(2);
    (even(width), even(height))
}

fn write(
    encoders: &[VideoEncoder],
    mut source: VideoSource,
    (start, end): (f64, f64),
    path: &Path,
    cancelled: &AtomicBool,
    mut progress: impl FnMut(f64),
) -> Result<(), String> {
    let has_alpha = scale::has_alpha(source.frame_at(start)?.frame.format());
    let encoders = if has_alpha { &ALPHA_ENCODERS } else { encoders };
    let (width, height) = output_size((source.width(), source.height()));
    let format = VideoFormat { width, height, fps: FPS, bit_rate: Some(BIT_RATE), gop: GOP, codec_tag: None };
    let mut muxer = Muxer::create(path, "matroska", cancelled)?;
    let mut video = VideoTrack::open(&mut muxer, encoders, &format)?;
    muxer.write_header()?;

    let step = 1.0 / f64::from(FPS);
    let pixel = video.pixel_format();
    let bytes = width as usize * height as usize * if has_alpha { 8 } else { 3 };
    let mut scaler = Scaler::default();
    let mut reader = BackwardReader::converting(
        source,
        step,
        bytes,
        Box::new(move |frame| {
            if hwdecode::is_hardware(frame) {
                scaler.to_encoded(&hwdecode::download(frame)?, pixel, width, height)
            } else {
                scaler.to_encoded(frame, pixel, width, height)
            }
        }),
    );
    // 減掉一點點，避免浮點誤差讓剛好整數幀的範圍多出一幀
    let frames = (((end - start) / step - 1e-6).ceil() as u32).max(1);
    for i in 0..frames {
        muxer.check_cancelled()?;
        let time = (end - f64::from(i) * step - REVERSE_OFFSET).max(0.0);
        let frame = reader.frame_at(time)?.frame.clone();
        video.encode(&mut muxer, frame)?;
        progress(f64::from(i + 1) / f64::from(frames));
    }
    video.finish(&mut muxer)?;
    muxer.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{TempDir, fixture};

    /// 前 1 秒紅色、後 1 秒藍色
    const RED_THEN_BLUE: &str = "red_then_blue_64x36_2s.mp4";

    /// 只用 CPU 編碼，結果才不會因為電腦而不同
    fn prepare(cache: &ReverseCache, name: &str, start: f64, end: f64) -> Result<Outcome, String> {
        cache.prepare_with(&[CPU, ENCODERS[4]], &fixture(name), start, end, &AtomicBool::new(false), |_| {})
    }

    fn files(dir: &TempDir) -> usize {
        fs::read_dir(&dir.0).unwrap().count()
    }

    #[test]
    fn the_file_plays_only_the_range_backwards() {
        let dir = TempDir::new("reverse-range");
        let cache = ReverseCache::new(dir.0.clone());
        prepare(&cache, RED_THEN_BLUE, 0.5, 1.7).unwrap();
        let file = cache.find(&fixture(RED_THEN_BLUE), 0.5, 1.7).unwrap();
        assert_eq!((file.start, file.end, file.size), (0.5, 1.7, (64, 36)));
        let mut video = VideoSource::open(&file.path).unwrap();
        assert!((video.duration() - 1.2).abs() < 0.04, "長度 {}", video.duration());
        // 1.7 往前到 1.0 是藍色，之後是紅色
        for (time, blue) in [(0.0, true), (0.65, true), (0.75, false), (1.19, false)] {
            let [r, _, b, _] = video.rgba_at(time, 64, 36).unwrap().pixel(32, 18);
            assert_eq!((b > 240 && r < 10, r > 240 && b < 10), (blue, !blue), "{time} 秒：({r},_,{b})");
        }
    }

    #[test]
    fn frames_come_in_exactly_the_opposite_order() {
        let dir = TempDir::new("reverse-order");
        let cache = ReverseCache::new(dir.0.clone());
        let name = "moving_1080p_hevc.mp4";
        prepare(&cache, name, 0.0, 0.5).unwrap();
        let file = cache.find(&fixture(name), 0.0, 0.5).unwrap();
        let (mut original, mut reversed) = (VideoSource::open(&fixture(name)).unwrap(), VideoSource::open(&file.path).unwrap());
        let difference = |a: &crate::image::RgbaImage, b: &crate::image::RgbaImage| {
            a.data.iter().zip(&b.data).map(|(a, b)| u64::from(a.abs_diff(*b))).sum::<u64>() as f64 / a.data.len() as f64
        };
        for k in [0, 1, 7, 14] {
            let image = reversed.rgba_at(f64::from(k) / 30.0, 320, 180).unwrap();
            // 和前後的其他幀相比，最像的就是對應的那一幀
            let differences: Vec<f64> = (0..15)
                .map(|i| difference(&image, &original.rgba_at(0.5 - f64::from(i) / 30.0 - 0.002, 320, 180).unwrap()))
                .collect();
            let best = (0..15).min_by(|&a, &b| differences[a].total_cmp(&differences[b])).unwrap();
            assert_eq!(best, k as usize, "第 {k} 幀：{differences:?}");
        }
    }

    #[test]
    fn a_file_that_covers_the_range_is_used_again() {
        let dir = TempDir::new("reverse-reuse");
        let cache = ReverseCache::new(dir.0.join("還沒建立"));
        assert_eq!(prepare(&cache, RED_THEN_BLUE, 0.5, 1.5), Ok(Outcome::Finished));
        let asset = fixture(RED_THEN_BLUE);
        // 完全相同和比較短的範圍都不用重做
        for (start, end) in [(0.5, 1.5), (0.7, 1.2)] {
            let mut called = false;
            let progress = |_| called = true;
            cache.prepare_with(&[CPU], &asset, start, end, &AtomicBool::new(false), progress).unwrap();
            assert!(!called && cache.find(&asset, start, end).is_some());
        }
        assert_eq!(cache.find(&asset, 0.4, 1.0), None);
        assert_eq!(cache.find(&fixture("red_64x36_2s.mp4"), 0.5, 1.5), None);
    }

    #[test]
    fn a_changed_asset_needs_a_new_file() {
        let dir = TempDir::new("reverse-changed");
        let asset = dir.0.join("a.mp4");
        fs::copy(fixture(RED_THEN_BLUE), &asset).unwrap();
        let cache = ReverseCache::new(dir.0.join("reverse"));
        let encoders = [ENCODERS[4]];
        cache.prepare_with(&encoders, &asset, 0.0, 0.5, &AtomicBool::new(false), |_| {}).unwrap();
        assert!(cache.find(&asset, 0.0, 0.5).is_some());
        fs::copy(fixture("red_64x36_2s.mp4"), &asset).unwrap();
        fs::File::options().write(true).open(&asset).unwrap().set_modified(SystemTime::now()).unwrap();
        assert_eq!(cache.find(&asset, 0.0, 0.5), None);
    }

    #[test]
    fn cancelling_or_failing_leaves_no_files() {
        let dir = TempDir::new("reverse-cancel");
        let cache = ReverseCache::new(dir.0.clone());
        let asset = fixture(RED_THEN_BLUE);
        for cancel_at in [0.0, 0.5, 1.0] {
            let cancelled = AtomicBool::new(false);
            let outcome = cache.prepare_with(&[CPU, ENCODERS[4]], &asset, 0.0, 1.0, &cancelled, |p| {
                if p >= cancel_at {
                    cancelled.store(true, Ordering::Relaxed);
                }
            });
            assert_eq!(outcome, Ok(Outcome::Cancelled));
            assert_eq!(files(&dir), 0);
        }
        let broken = encoder("does_not_exist", Pixel::P010LE, &[]);
        let error = cache.prepare_with(&[broken], &asset, 0.0, 1.0, &AtomicBool::new(false), |_| {}).unwrap_err();
        assert!(error.contains("does_not_exist"), "{error}");
        assert!(prepare(&cache, "does_not_exist.mp4", 0.0, 1.0).is_err());
        assert!(prepare(&cache, RED_THEN_BLUE, 1.0, 1.0).is_err());
        assert_eq!(files(&dir), 0);
    }

    #[test]
    fn transparency_is_kept() {
        let dir = TempDir::new("reverse-alpha");
        let cache = ReverseCache::new(dir.0.clone());
        prepare(&cache, "half_transparent.mov", 0.0, 0.3).unwrap();
        let file = cache.find(&fixture("half_transparent.mov"), 0.0, 0.3).unwrap();
        let mut video = VideoSource::open(&file.path).unwrap();
        assert!(scale::has_alpha(video.frame_at(0.1).unwrap().frame.format()));
    }

    #[test]
    fn large_assets_are_scaled_down_to_1080p() {
        assert_eq!(output_size((3840, 2160)), (1920, 1080));
        assert_eq!(output_size((2160, 3840)), (1080, 1920));
        assert_eq!(output_size((1280, 720)), (1280, 720));
        assert_eq!(output_size((101, 51)), (102, 52));
    }

    #[test]
    fn only_files_unused_for_30_days_are_removed() {
        let dir = TempDir::new("reverse-unused");
        let days_ago = |name: &str, days: u64| {
            let path = dir.file(name, "x");
            let time = SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60);
            fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
            path
        };
        let (old, recent) = (days_ago("old.mkv", 31), days_ago("recent.mkv", 29));
        let (leftover, other) = (days_ago("a.mkv.0.tmp", 0), days_ago("other.txt", 99));
        ReverseCache::new(dir.0.clone()).remove_unused();
        assert_eq!([old, recent, leftover, other].map(|p| p.exists()), [false, true, false, true]);
    }
}
