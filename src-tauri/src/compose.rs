//! 依前端傳來的編輯區快照，合成某個時間點的畫面（ADR 0001）。

use crate::color::{self, Adjustment};
use crate::image::RgbaImage;
use crate::lut::LutCache;
use crate::video::VideoSource;
use serde::Deserialize;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// 沒有畫面的地方要填什麼
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Background {
    Black,
    /// 補邊和空白是透明的，也保留素材本身的透明
    Transparent,
}

/// 合成的畫面規格
#[derive(Debug, Clone, Copy)]
pub struct Output {
    pub width: u32,
    pub height: u32,
    pub background: Background,
}

impl Output {
    /// 預覽固定 1280×720，要和前端的 Preview.tsx 一致
    pub const PREVIEW: Self = Self { width: 1280, height: 720, background: Background::Black };
}

/// 查詢時間點時往後的誤差容許（秒）：片段的起點和結尾是加減出來的，相鄰的兩個片段之間可能差一點點
const TIME_TOLERANCE: f64 = 1e-6;

/// 前端傳來的編輯區快照。軌道由上到下排列。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TimelineSnapshot {
    pub tracks: Vec<TrackSnapshot>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TrackSnapshot {
    pub clips: Vec<ClipSnapshot>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipKind {
    Video,
    /// 音軌片段：只有聲音
    Audio,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipSnapshot {
    #[serde(rename = "type")]
    pub kind: ClipKind,
    /// 聲音已經分離成音軌片段，這個片段不再有聲音
    #[serde(default)]
    pub audio_detached: bool,
    /// 素材的原始檔路徑
    pub path: String,
    /// 在軌道上的起點時間（秒）
    pub start: f64,
    /// 對應素材的哪一段：起點和長度（秒）
    pub source_start: f64,
    pub duration: f64,
    /// 色彩調整；沒有任何調整時省略
    #[serde(default)]
    pub color: Option<Adjustment>,
}

pub struct Compositor {
    output: Output,
    snapshot: TimelineSnapshot,
    /// 依素材路徑快取的解碼器：連續請求相鄰時間點時可以順著往下解碼
    sources: HashMap<String, VideoSource>,
    luts: LutCache,
}

impl Default for Compositor {
    fn default() -> Self {
        Self::new(Output::PREVIEW)
    }
}

impl Compositor {
    pub fn new(output: Output) -> Self {
        Self { output, snapshot: TimelineSnapshot::default(), sources: HashMap::new(), luts: LutCache::default() }
    }

    /// 換成新的快照，只留下有畫面的片段。不再使用的素材，解碼器也一起釋放。
    pub fn set_timeline(&mut self, mut snapshot: TimelineSnapshot) {
        for track in &mut snapshot.tracks {
            track.clips.retain(|c| c.kind == ClipKind::Video);
        }
        let clips = || snapshot.tracks.iter().flat_map(|t| &t.clips);
        let used: HashSet<&str> = clips().map(|c| c.path.as_str()).collect();
        self.sources.retain(|path, _| used.contains(path.as_str()));
        self.luts.retain(&clips().filter_map(|c| Some(c.color.as_ref()?.lut.as_ref()?.path.as_str())).collect());
        self.snapshot = snapshot;
    }

    /// 合成時間點 `time`（秒）的畫面：由上到下找第一條在這個時間點有片段的軌道，
    /// 用那個片段的畫面，等比例縮放置中、補邊。所有軌道都是空白時只有背景，素材打不開時是黑屏。
    pub fn compose(&mut self, time: f64) -> Result<RgbaImage, String> {
        let Output { width, height, background } = self.output;
        let time = time + TIME_TOLERANCE;
        let mut frame = match background {
            Background::Black => RgbaImage::black(width, height),
            Background::Transparent => RgbaImage::transparent(width, height),
        };
        let Some(clip) = self
            .snapshot
            .tracks
            .iter()
            .find_map(|t| t.clips.iter().find(|c| c.start <= time && time < c.start + c.duration))
        else {
            return Ok(frame);
        };

        let source = match self.sources.entry(clip.path.clone()) {
            Entry::Occupied(e) => e.into_mut(),
            Entry::Vacant(e) => match VideoSource::open(Path::new(&clip.path)) {
                Ok(source) => e.insert(source),
                Err(message) => {
                    // 遺失的素材是黑屏。不記住失敗，檔案放回來後就恢復正常
                    eprintln!("{message}");
                    return Ok(RgbaImage::black(width, height));
                }
            },
        };
        let (w, h) = fit_inside(source.width(), source.height(), width, height);
        let deep = source.deep_rgb_at(clip.source_start + (time - clip.start), w, h)?;
        let image = color::render(&deep, clip.color.as_ref(), &mut self.luts, background);
        if (w, h) == (width, height) {
            return Ok(image);
        }
        frame.blit(&image, (width - w) / 2, (height - h) / 2);
        Ok(frame)
    }
}

/// 等比例縮放到放得進 max_w×max_h 的最大尺寸（寬高取偶數，YUV 轉換比較不會出問題）。
fn fit_inside(w: u32, h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    let (w, h) = (f64::from(w.max(1)), f64::from(h.max(1)));
    let scale = (f64::from(max_w) / w).min(f64::from(max_h) / h);
    let even = |v: f64, max: u32| (((v / 2.0).round() as u32) * 2).clamp(2, max);
    (even(w * scale, max_w), even(h * scale, max_h))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::Lut;
    use crate::test_support::{INVERT_CUBE, TempDir, fixture};

    fn clip(name: &str, start: f64, duration: f64) -> ClipSnapshot {
        ClipSnapshot {
            kind: ClipKind::Video,
            audio_detached: false,
            path: fixture(name).to_string_lossy().into_owned(),
            start,
            source_start: 0.0,
            duration,
            color: None,
        }
    }

    fn track(clips: Vec<ClipSnapshot>) -> TrackSnapshot {
        TrackSnapshot { clips }
    }

    fn assert_color(frame: &RgbaImage, x: u32, y: u32, expected: [u8; 3]) {
        let [r, g, b, _] = frame.pixel(x, y);
        let close = [r, g, b]
            .iter()
            .zip(expected)
            .all(|(&a, e)| (i32::from(a) - i32::from(e)).abs() <= 40);
        assert!(close, "({x},{y}) 應該接近 {expected:?}，實際 ({r},{g},{b})");
    }

    /// 只有一個片段
    fn compositor_with(output: Output, clip: ClipSnapshot) -> Compositor {
        let mut compositor = Compositor::new(output);
        compositor.set_timeline(TimelineSnapshot { tracks: vec![track(vec![clip])] });
        compositor
    }

    #[test]
    fn colors_are_right_for_every_color_space_and_range() {
        // 每支測試影片都是同一個橘色，只是用不同的色彩空間和範圍儲存
        for name in [
            "orange_bt601_limited.mkv",
            "orange_bt601_full.mkv",
            "orange_bt709_limited.mkv",
            "orange_bt709_full.mkv",
            // 沒有標示色彩空間：小尺寸當作 BT.601，HD 以上當作 BT.709
            "orange_untagged_sd.mkv",
            // 480×854：高度超過 720，但不是 HD
            "orange_untagged_sd_portrait.mkv",
            "orange_untagged_hd.mkv",
        ] {
            let frame = compositor_with(Output::PREVIEW, clip(name, 0.0, 0.2)).compose(0.1).unwrap();
            let [r, g, b, _] = frame.pixel(640, 360);
            let close = r.abs_diff(200) <= 2 && g.abs_diff(100) <= 2 && b.abs_diff(50) <= 2;
            assert!(close, "{name} 應該是 (200, 100, 50)，實際 ({r},{g},{b})");
        }
    }

    /// 橘色 (200, 100, 50) 調整後的顏色
    fn adjusted_orange(color: Adjustment) -> [i32; 3] {
        let clip = ClipSnapshot { color: Some(color), ..clip("orange_bt709_limited.mkv", 0.0, 0.5) };
        let frame = compositor_with(Output::PREVIEW, clip).compose(0.1).unwrap();
        let [r, g, b, a] = frame.pixel(640, 360);
        assert_eq!(a, 255);
        [r, g, b].map(i32::from)
    }

    #[test]
    fn zero_adjustments_do_not_change_the_picture() {
        let plain = clip("orange_bt709_limited.mkv", 0.0, 0.5);
        let zero = ClipSnapshot { color: Some(Adjustment::default()), ..plain.clone() };
        let plain = compositor_with(Output::PREVIEW, plain).compose(0.1).unwrap();
        let zero = compositor_with(Output::PREVIEW, zero).compose(0.1).unwrap();
        assert!(plain.data == zero.data);
    }

    #[test]
    fn temperature_goes_from_blue_to_yellow() {
        let [r, g, b] = adjusted_orange(Adjustment { temperature: -50.0, ..Default::default() });
        assert!(r < 190 && g < 100 && b > 55, "應該偏藍，實際 ({r},{g},{b})");
        let [r, g, b] = adjusted_orange(Adjustment { temperature: 50.0, ..Default::default() });
        assert!(r > 210 && g > 100 && b < 45, "應該偏黃，實際 ({r},{g},{b})");
    }

    #[test]
    fn tint_goes_from_green_to_magenta() {
        let [r, g, b] = adjusted_orange(Adjustment { tint: -50.0, ..Default::default() });
        assert!(r < 190 && g > 110 && b < 48, "應該偏綠，實際 ({r},{g},{b})");
        let [r, g, b] = adjusted_orange(Adjustment { tint: 50.0, ..Default::default() });
        assert!(r > 210 && g < 90 && b > 52, "應該偏洋紅，實際 ({r},{g},{b})");
    }

    #[test]
    fn saturation_goes_from_gray_to_double() {
        // BT.709 的亮度：0.2126×200 + 0.7152×100 + 0.0722×50 ≈ 118
        let [r, g, b] = adjusted_orange(Adjustment { saturation: -50.0, ..Default::default() });
        assert!([r, g, b].iter().all(|c| (c - 118).abs() <= 2), "應該是灰色，實際 ({r},{g},{b})");
        // 每個顏色和亮度的差距變成兩倍：255（超出）、82、0（超出）
        let [r, g, b] = adjusted_orange(Adjustment { saturation: 50.0, ..Default::default() });
        assert!(r == 255 && (g - 82).abs() <= 3 && b == 0, "實際 ({r},{g},{b})");
    }

    #[test]
    fn exposure_changes_the_light_by_two_stops() {
        // 光線變成 1/4 或 4 倍；用 gamma 2.2 換算成畫面的數值是 0.5325 或 1.878 倍
        let [r, g, b] = adjusted_orange(Adjustment { exposure: -50.0, ..Default::default() });
        assert!((r - 107).abs() <= 3 && (g - 53).abs() <= 3 && (b - 27).abs() <= 3, "實際 ({r},{g},{b})");
        let [r, g, b] = adjusted_orange(Adjustment { exposure: 50.0, ..Default::default() });
        assert!(r == 255 && (g - 188).abs() <= 3 && (b - 94).abs() <= 3, "實際 ({r},{g},{b})");
    }

    #[test]
    fn contrast_halves_or_doubles_the_distance_from_middle_gray() {
        let [r, g, b] = adjusted_orange(Adjustment { contrast: -50.0, ..Default::default() });
        assert!((r - 164).abs() <= 2 && (g - 114).abs() <= 2 && (b - 89).abs() <= 2, "實際 ({r},{g},{b})");
        let [r, g, b] = adjusted_orange(Adjustment { contrast: 50.0, ..Default::default() });
        assert!(r == 255 && (g - 72).abs() <= 3 && b == 0, "實際 ({r},{g},{b})");
    }

    #[test]
    fn exposure_comes_before_contrast_and_saturation_comes_last() {
        // 先變暗再加對比：紅色 107 → 87。反過來的話，紅色會先變成 255，再變暗成 136
        let [r, ..] = adjusted_orange(Adjustment { exposure: -50.0, contrast: 50.0, ..Default::default() });
        assert!((r - 87).abs() <= 4, "實際 {r}");
        // 飽和度最後才套用，所以不論色溫和色調，黑白都是灰色
        let [r, g, b] = adjusted_orange(Adjustment { temperature: 50.0, tint: -30.0, saturation: -50.0, ..Default::default() });
        assert!((r - g).abs() <= 1 && (g - b).abs() <= 1, "實際 ({r},{g},{b})");
    }

    fn with_lut(path: &Path, strength: f32) -> Adjustment {
        Adjustment { lut: Some(Lut { path: path.to_string_lossy().into_owned(), strength }), ..Default::default() }
    }

    fn assert_close(actual: [i32; 3], expected: [i32; 3]) {
        let close = actual.iter().zip(expected).all(|(a, e)| (a - e).abs() <= 3);
        assert!(close, "應該是 {expected:?}，實際 {actual:?}");
    }

    #[test]
    fn a_lut_is_mixed_with_the_original_by_its_strength() {
        let dir = TempDir::new("lut-strength");
        let lut = dir.file("invert.cube", INVERT_CUBE);
        assert_close(adjusted_orange(with_lut(&lut, 0.0)), [200, 100, 50]);
        assert_close(adjusted_orange(with_lut(&lut, 50.0)), [128, 128, 128]);
        assert_close(adjusted_orange(with_lut(&lut, 100.0)), [55, 155, 205]);
    }

    #[test]
    fn a_lut_can_be_in_a_folder_with_any_name() {
        let dir = TempDir::new("lut-path");
        let lut = dir.file(r"我的 LUT\DJI [D-Log M], 'v1'; 轉 Rec.709.cube", INVERT_CUBE);
        assert_close(adjusted_orange(with_lut(&lut, 100.0)), [55, 155, 205]);
    }

    #[test]
    fn a_lut_is_applied_before_the_other_adjustments() {
        let dir = TempDir::new("lut-order");
        let lut = dir.file("invert.cube", INVERT_CUBE);
        // 先反轉再變暗：(55, 155, 205) × 0.5325。反過來的話，紅色會是 148
        let color = Adjustment { exposure: -50.0, ..with_lut(&lut, 100.0) };
        assert_close(adjusted_orange(color), [29, 83, 109]);
    }

    #[test]
    fn a_missing_or_broken_lut_is_skipped_and_the_rest_still_applies() {
        let dir = TempDir::new("lut-broken");
        let broken = dir.file("broken.cube", "這不是 LUT");
        for path in [dir.0.join("nope.cube"), broken] {
            assert_close(adjusted_orange(with_lut(&path, 100.0)), [200, 100, 50]);
            let color = Adjustment { saturation: -50.0, ..with_lut(&path, 100.0) };
            assert_close(adjusted_orange(color), [118, 118, 118]);
        }
    }

    #[test]
    fn a_lut_does_not_change_transparency() {
        let dir = TempDir::new("lut-alpha");
        let color = with_lut(&dir.file("invert.cube", INVERT_CUBE), 100.0);
        let output = Output { width: 128, height: 72, background: Background::Transparent };
        let clip = ClipSnapshot { color: Some(color), ..clip("half_transparent.mov", 0.0, 0.5) };
        let frame = compositor_with(output, clip).compose(0.1).unwrap();
        assert_eq!((frame.pixel(20, 36)[3], frame.pixel(108, 36)[3]), (255, 0));
    }

    #[test]
    fn each_clip_uses_its_own_lut() {
        let dir = TempDir::new("lut-each");
        let color = with_lut(&dir.file("invert.cube", INVERT_CUBE), 100.0);
        let mut compositor = Compositor::default();
        compositor.set_timeline(TimelineSnapshot {
            tracks: vec![track(vec![
                ClipSnapshot { color: Some(color), ..clip("red_64x36_2s.mp4", 0.0, 1.0) },
                clip("red_64x36_2s.mp4", 1.0, 1.0),
            ])],
        });
        assert_color(&compositor.compose(0.5).unwrap(), 640, 360, [0, 255, 255]);
        assert_color(&compositor.compose(1.5).unwrap(), 640, 360, RED);
    }

    #[test]
    fn ten_bit_sources_keep_their_precision_until_the_end() {
        // 10-bit 的漸層只跨了 128 階，也就是 8-bit 的 32 階。對比變成兩倍後，仍要有兩倍的細節
        let color = Adjustment { contrast: 50.0, ..Default::default() };
        let clip = ClipSnapshot { color: Some(color), ..clip("ramp_10bit.mkv", 0.0, 0.2) };
        let frame = compositor_with(Output { width: 256, height: 36, ..Output::PREVIEW }, clip).compose(0.0).unwrap();
        let levels: HashSet<u8> = (0..256).map(|x| frame.pixel(x, 18)[0]).collect();
        assert!(levels.len() > 60, "只剩 {} 階", levels.len());
    }

    #[test]
    fn color_adjustments_do_not_change_transparency() {
        let color = Adjustment { exposure: -50.0, contrast: -50.0, saturation: -50.0, ..Default::default() };
        let output = Output { width: 128, height: 72, background: Background::Transparent };
        let clip = ClipSnapshot { color: Some(color), ..clip("half_transparent.mov", 0.0, 0.5) };
        let frame = compositor_with(output, clip).compose(0.1).unwrap();
        assert_eq!((frame.pixel(20, 36)[3], frame.pixel(108, 36)[3]), (255, 0));
    }

    #[test]
    fn untagged_range_is_limited() {
        // 這支影片沒有標示範圍；當成完整範圍的話，紅色會偏暗、綠色和藍色不是 0
        let frame = compositor_with(Output::PREVIEW, clip("red_64x36_2s.mp4", 0.0, 1.0)).compose(0.5).unwrap();
        let [r, g, b, _] = frame.pixel(640, 360);
        assert!(r >= 250 && g <= 5 && b <= 5, "實際 ({r},{g},{b})");
    }

    #[test]
    fn rgb_sources_keep_their_colors() {
        // 這支影片存的就是 RGB (255, 0, 0)，沒有標示色彩空間和範圍
        let frame = compositor_with(Output::PREVIEW, clip("half_transparent.mov", 0.0, 0.5)).compose(0.1).unwrap();
        let [r, g, b, _] = frame.pixel(200, 360);
        // swscale 內部的計算會差 1
        assert!(r >= 254 && g <= 1 && b <= 1, "實際 ({r},{g},{b})");
    }

    #[test]
    fn the_size_and_background_are_parameters() {
        let output = |background| Output { width: 854, height: 480, background };
        // 4:3 縮放到 640×480，左右各 107 像素
        let mut black = compositor_with(output(Background::Black), clip("lime_48x36_2s.mp4", 0.0, 1.0));
        let frame = black.compose(0.5).unwrap();
        assert_eq!((frame.width, frame.height), (854, 480));
        assert_eq!(frame.pixel(50, 240), [0, 0, 0, 255]);
        assert_color(&frame, 120, 10, GREEN);

        let mut transparent = compositor_with(output(Background::Transparent), clip("lime_48x36_2s.mp4", 0.0, 1.0));
        let frame = transparent.compose(0.5).unwrap();
        assert_eq!(frame.pixel(50, 240)[3], 0, "補邊應該是透明的");
        assert_eq!(frame.pixel(427, 240)[3], 255);
        assert_color(&frame, 427, 240, GREEN);
        let gap = transparent.compose(1.5).unwrap();
        assert!(gap.data.chunks(4).all(|p| p[3] == 0), "空白應該是透明的");
    }

    #[test]
    fn a_missing_asset_is_opaque_black_even_on_a_transparent_background() {
        let output = Output { width: 128, height: 72, background: Background::Transparent };
        let frame = compositor_with(output, clip("does_not_exist.mp4", 0.0, 1.0)).compose(0.5).unwrap();
        assert!(frame.data.chunks(4).all(|p| p == [0, 0, 0, 255]));
    }

    #[test]
    fn transparency_is_kept_or_shown_on_black() {
        // 左半是不透明的紅色，右半完全透明
        let output = |background| Output { width: 128, height: 72, background };
        for name in ["half_transparent.mov", "half_transparent_vp8.webm", "half_transparent_vp9.webm"] {
            let half = || clip(name, 0.0, 0.5);
            let frame = compositor_with(output(Background::Transparent), half()).compose(0.1).unwrap();
            // WebM 的透明也是有損壓縮，會差一點點
            assert!(frame.pixel(20, 36)[3] >= 253 && frame.pixel(108, 36)[3] <= 2, "{name}");
            let frame = compositor_with(output(Background::Black), half()).compose(0.1).unwrap();
            assert_color(&frame, 20, 36, RED);
            assert_eq!(frame.pixel(108, 36), [0, 0, 0, 255], "{name}");
        }
    }

    const RED: [u8; 3] = [255, 0, 0];
    const BLUE: [u8; 3] = [0, 0, 255];
    const GREEN: [u8; 3] = [0, 255, 0];
    const BLACK: [u8; 3] = [0, 0, 0];

    #[test]
    fn four_by_three_clip_gets_black_bars_left_and_right() {
        let mut compositor = Compositor::default();
        compositor.set_timeline(TimelineSnapshot {
            tracks: vec![track(vec![clip("lime_48x36_2s.mp4", 3.0, 2.0)])],
        });
        let frame = compositor.compose(4.0).unwrap();
        // 4:3 縮放到 960×720，左右各 160 像素黑邊
        assert_color(&frame, 640, 360, GREEN);
        assert_color(&frame, 180, 10, GREEN);
        assert_color(&frame, 1100, 710, GREEN);
        assert_color(&frame, 140, 360, BLACK);
        assert_color(&frame, 1140, 360, BLACK);
    }

    #[test]
    fn upper_track_covers_lower_track() {
        let mut compositor = Compositor::default();
        compositor.set_timeline(TimelineSnapshot {
            tracks: vec![
                track(vec![clip("red_64x36_2s.mp4", 0.0, 1.0)]),
                track(vec![clip("blue_64x36_2s.mp4", 0.0, 2.0)]),
            ],
        });
        let frame = compositor.compose(0.5).unwrap();
        assert_color(&frame, 960, 540, RED);
        // 上方的片段結束後，露出下方軌道
        let frame = compositor.compose(1.5).unwrap();
        assert_color(&frame, 960, 540, BLUE);
        // 所有軌道都是空白
        let frame = compositor.compose(2.5).unwrap();
        assert_color(&frame, 960, 540, BLACK);
    }

    #[test]
    fn audio_clips_do_not_affect_the_picture() {
        let audio = ClipSnapshot { kind: ClipKind::Audio, ..clip("red_64x36_2s.mp4", 0.0, 2.0) };
        let mut compositor = Compositor::default();
        compositor.set_timeline(TimelineSnapshot {
            tracks: vec![track(vec![audio]), track(vec![clip("blue_64x36_2s.mp4", 0.0, 1.0)])],
        });
        assert_color(&compositor.compose(0.5).unwrap(), 640, 360, BLUE);
        // 只剩音軌片段的時間是黑屏
        assert_color(&compositor.compose(1.5).unwrap(), 640, 360, BLACK);
    }

    #[test]
    fn a_missing_asset_is_black_until_the_file_is_back() {
        let dir = TempDir::new("compose-missing");
        let path = dir.0.join("a.mp4");
        let missing = ClipSnapshot { path: path.to_string_lossy().into_owned(), ..clip("red_64x36_2s.mp4", 0.0, 1.0) };
        let mut compositor = Compositor::default();
        compositor.set_timeline(TimelineSnapshot {
            tracks: vec![track(vec![missing, clip("blue_64x36_2s.mp4", 1.0, 1.0)])],
        });
        assert_color(&compositor.compose(0.5).unwrap(), 640, 360, BLACK);
        // 其他片段正常
        assert_color(&compositor.compose(1.5).unwrap(), 640, 360, BLUE);

        std::fs::copy(fixture("red_64x36_2s.mp4"), &path).unwrap();
        assert_color(&compositor.compose(0.5).unwrap(), 640, 360, RED);
    }

    #[test]
    fn reads_the_snapshot_sent_by_the_frontend() {
        let json = r#"{"tracks":[{"clips":[
            {"path":"a.mp4","type":"video","start":1,"sourceStart":2,"duration":3,"audioDetached":true,
             "color":{"lut":{"path":"a.cube","strength":80},"temperature":1,"tint":2,"saturation":3,"exposure":4,"contrast":-5.0}},
            {"path":"a.mp4","type":"audio","start":1,"sourceStart":2,"duration":3}]}]}"#;
        let snapshot: TimelineSnapshot = serde_json::from_str(json).unwrap();
        let clips = &snapshot.tracks[0].clips;
        assert_eq!((clips[0].kind, clips[0].audio_detached), (ClipKind::Video, true));
        assert_eq!((clips[1].kind, clips[1].audio_detached), (ClipKind::Audio, false));
        let lut = Some(Lut { path: "a.cube".into(), strength: 80.0 });
        let color = Adjustment { lut, temperature: 1.0, tint: 2.0, saturation: 3.0, exposure: 4.0, contrast: -5.0 };
        assert_eq!((clips[0].color.as_ref(), clips[1].color.as_ref()), (Some(&color), None));
    }

    #[test]
    fn all_tracks_empty_gives_a_black_frame() {
        let mut compositor = Compositor::default();
        compositor.set_timeline(TimelineSnapshot {
            tracks: vec![TrackSnapshot::default(), TrackSnapshot::default()],
        });
        let frame = compositor.compose(1.0).unwrap();
        assert_eq!((frame.width, frame.height), (1280, 720));
        assert!(
            frame.data.chunks(4).all(|p| p == [0, 0, 0, 255]),
            "所有像素都應該是黑色"
        );
    }
}
