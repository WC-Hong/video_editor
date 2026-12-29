//! 依前端傳來的編輯區快照，合成某個時間點的畫面（ADR 0001、0005）。

use crate::backward::{BackwardReader, REVERSE_OFFSET};
use crate::color::Adjustment;
use crate::gpu::{Gpu, Layer, SourceTexture};
use crate::image::RgbaImage;
use crate::lut::LutCache;
use crate::reverse::{ReverseCache, ReverseFile};
use crate::scale::Scaler;
use crate::shape::{Crop, Mask, Placement, Transform};
use crate::video::{DecodedFrame, VideoSource};
use ffmpeg_next::format::Pixel;
use ffmpeg_next::frame;
use serde::Deserialize;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::thread::JoinHandle;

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
    /// 預覽一開始的大小，之後依預覽區實際顯示的大小改變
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

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipKind {
    #[default]
    Video,
    /// 音軌片段：只有聲音
    Audio,
}

#[derive(Debug, Clone, Default, Deserialize)]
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
    #[serde(default)]
    pub crop: Crop,
    #[serde(default)]
    pub transform: Transform,
    #[serde(default)]
    pub mask: Option<Mask>,
    /// 定鏡：畫面固定是素材的這個時間點（秒），沒有聲音
    #[serde(default)]
    pub freeze: Option<f64>,
    /// 倒著播放素材的那一段
    #[serde(default)]
    pub reversed: bool,
}

impl ClipSnapshot {
    /// 使用素材的哪一段（秒）
    pub fn source_range(&self) -> (f64, f64) {
        (self.source_start, self.source_start + self.duration)
    }
}

/// 倒放的片段從哪裡取得畫面
pub enum Reversing {
    /// 用事先產生的倒放檔，預覽才跟得上；還沒有產生時是黑屏
    Cache(ReverseCache),
    /// 從原始素材倒著讀，每次往前 `step` 秒
    Original { step: f64 },
}

/// 軌道編號和素材路徑。每條軌道用自己的解碼器：同一個素材同時出現在兩條軌道時，
/// 共用解碼器會在兩個位置之間不斷來回 seek。
/// 倒放和正常播放的片段也分開。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SourceKey {
    track: usize,
    path: String,
    reversed: bool,
}

impl ClipSnapshot {
    pub fn source_key(&self, track: usize) -> SourceKey {
        SourceKey { track, path: self.path.clone(), reversed: self.reversed }
    }
}

impl TimelineSnapshot {
    /// 所有片段用到的解碼器，其他的可以釋放
    pub fn source_keys(&self) -> HashSet<SourceKey> {
        self.tracks.iter().enumerate().flat_map(|(i, t)| t.clips.iter().map(move |c| c.source_key(i))).collect()
    }
}

/// 往後或往前讀取影片
enum Reader {
    Forward(VideoSource),
    Backward(BackwardReader),
}

impl Reader {
    fn frame_at(&mut self, time: f64) -> Result<&DecodedFrame, String> {
        match self {
            Self::Forward(video) => video.frame_at(time),
            Self::Backward(video) => video.frame_at(time),
        }
    }

    fn size(&self) -> (u32, u32) {
        match self {
            Self::Forward(video) => (video.width(), video.height()),
            Self::Backward(video) => video.size(),
        }
    }
}

/// 片段在某個時間點的畫面要從哪裡讀取
struct Reading {
    path: PathBuf,
    time: f64,
    /// 往前讀取，每次幾秒
    backward: Option<f64>,
    /// 素材的寬高；None 時和檔案相同
    size: Option<(u32, u32)>,
}

/// 一個打開的素材，以及它放在顯示卡裡的目前這一幀
struct OpenSource {
    /// 打開的檔案，可能是素材的倒放檔
    path: PathBuf,
    reader: Reader,
    /// 材質和它是第幾幀；同一幀不用重新放進顯示卡
    texture: Option<(u64, SourceTexture)>,
    scaler: Scaler,
}

impl OpenSource {
    fn open(gpu: &Gpu, reading: &Reading) -> Result<Self, String> {
        let video = VideoSource::open_with(&reading.path, gpu.decoder())?;
        let reader = match reading.backward {
            Some(step) => Reader::Backward(BackwardReader::new(video, step)),
            None => Reader::Forward(video),
        };
        Ok(Self { path: reading.path.clone(), reader, texture: None, scaler: Scaler::default() })
    }

    /// 把素材時間 `time`（秒）的畫面放進顯示卡。
    fn load(&mut self, gpu: &Gpu, time: f64) -> Result<(), String> {
        let DecodedFrame { id, frame, .. } = self.reader.frame_at(time)?;
        if self.texture.as_ref().is_some_and(|(loaded, _)| loaded == id) {
            return Ok(());
        }
        let previous = self.texture.take().map(|(_, texture)| texture);
        self.texture = Some((*id, SourceTexture::upload(gpu, frame, &mut self.scaler, previous)?));
        Ok(())
    }
}

/// 播放時，在片段開始前多久先打開它的素材（秒）
const PREPARE_AHEAD: f64 = 1.0;

/// 在背景打開的、下一個片段的素材，已經解碼到它的第一個畫面
struct Upcoming {
    clip: usize,
    path: PathBuf,
    opening: JoinHandle<Result<VideoSource, String>>,
}

/// 和顯示卡有關的東西。顯示卡不能用了的時候，全部丟掉重新建立。
struct Renderer {
    // 依宣告的順序釋放：解碼器和材質要在裝置之前
    sources: HashMap<SourceKey, OpenSource>,
    /// 每條軌道最多一個
    upcoming: HashMap<usize, Upcoming>,
    luts: LutCache,
    gpu: Gpu,
}

/// 在某個時間點要畫的一個片段
enum Visible {
    /// 遺失的素材，是黑屏
    Missing,
    Clip { track: usize, clip: usize, placement: Placement },
}

pub struct Compositor {
    output: Output,
    snapshot: TimelineSnapshot,
    reversing: Reversing,
    /// 這份快照裡倒放的片段（軌道和第幾個）使用的倒放檔，不用每一幀都去找
    reverse_files: HashMap<(usize, usize), ReverseFile>,
    /// 第一次合成時才建立
    renderer: Option<Renderer>,
}

impl Default for Compositor {
    fn default() -> Self {
        Self::new(Output::PREVIEW)
    }
}

impl Compositor {
    pub fn new(output: Output) -> Self {
        Self {
            output,
            snapshot: TimelineSnapshot::default(),
            reversing: Reversing::Original { step: 1.0 / 30.0 },
            reverse_files: HashMap::new(),
            renderer: None,
        }
    }

    pub fn reversing(self, reversing: Reversing) -> Self {
        Self { reversing, ..self }
    }

    /// 換成新的快照，只留下有畫面的片段。不再使用的素材，解碼器也一起釋放。
    pub fn set_timeline(&mut self, mut snapshot: TimelineSnapshot) {
        for track in &mut snapshot.tracks {
            track.clips.retain(|c| c.kind == ClipKind::Video);
        }
        if let Some(renderer) = &mut self.renderer {
            renderer.release_unused(&snapshot);
        }
        self.snapshot = snapshot;
        self.reverse_files.clear();
    }

    /// 第 `track` 條軌道的第 `index` 個片段，在時間點 `time` 的畫面要從哪裡讀取。沒有畫面時是 None
    fn locate(&mut self, track: usize, index: usize, time: f64) -> Option<Reading> {
        let clip = &self.snapshot.tracks[track].clips[index];
        // 遺失的素材沒有路徑
        if clip.path.is_empty() {
            return None;
        }
        let path = PathBuf::from(&clip.path);
        let offset = time - clip.start;
        if let Some(freeze) = clip.freeze {
            return Some(Reading { path, time: freeze, backward: None, size: None });
        }
        if !clip.reversed {
            return Some(Reading { path, time: clip.source_start + offset, backward: None, size: None });
        }
        let (start, end) = clip.source_range();
        match &self.reversing {
            Reversing::Original { step } => {
                Some(Reading { path, time: (end - offset - REVERSE_OFFSET).max(0.0), backward: Some(*step), size: None })
            }
            Reversing::Cache(cache) => {
                let file = match self.reverse_files.entry((track, index)) {
                    Entry::Occupied(e) => e.into_mut(),
                    // 不記住還沒有的，產生之後馬上就能顯示
                    Entry::Vacant(e) => e.insert(cache.find(&path, start, end)?),
                };
                Some(Reading {
                    path: file.path.clone(),
                    time: file.end - end + offset,
                    backward: None,
                    size: Some(file.size),
                })
            }
        }
    }

    pub fn set_size(&mut self, width: u32, height: u32) {
        self.output = Output { width, height, ..self.output };
    }

    /// 顯示卡已經不能用了，下次合成時會重新建立
    pub fn is_lost(&self) -> bool {
        self.renderer.as_ref().is_some_and(|r| r.gpu.is_lost())
    }

    #[cfg(test)]
    fn on_hardware(output: Output) -> Self {
        let gpu = Gpu::hardware().unwrap();
        Self { renderer: Some(Renderer::new(gpu)), ..Self::new(output) }
    }

    /// 合成時間點 `time`（秒）的畫面，複製到記憶體。
    pub fn compose(&mut self, time: f64) -> Result<RgbaImage, String> {
        let opaque = self.output.background == Background::Black;
        self.render(time)?.read(opaque)
    }

    /// 合成時間點 `time`（秒）的畫面，轉成編碼器要的 YUV。`size` 不能比輸出的畫面小，多的部分重複邊緣的像素。
    pub fn compose_yuv(&mut self, time: f64, size: (u32, u32), format: Pixel) -> Result<frame::Video, String> {
        self.render(time)?.read_yuv(size, format)
    }

    /// 合成時間點 `time`（秒）的畫面，留在顯示卡裡。由下往上疊放每條軌道在這個時間點的片段，
    /// 沒有畫面的地方是透明的。
    pub fn render(&mut self, time: f64) -> Result<&mut Gpu, String> {
        if self.is_lost() {
            self.renderer = None;
        }
        if self.renderer.is_none() {
            self.renderer = Some(Renderer::new(Gpu::new()?));
        }
        let time = time + TIME_TOLERANCE;
        let size = (self.output.width, self.output.height);
        let mut visible = Vec::new();
        for track in 0..self.snapshot.tracks.len() {
            let active = |c: &ClipSnapshot| c.start <= time && time < c.start + c.duration;
            let Some(index) = self.snapshot.tracks[track].clips.iter().position(active) else { continue };
            let reading = self.locate(track, index, time);
            let clip = &self.snapshot.tracks[track].clips[index];
            let (layer, covers) = self.renderer.as_mut().unwrap().prepare(track, index, clip, reading, size)?;
            visible.extend(layer);
            // 下面的軌道完全看不到，不用解碼
            if covers {
                break;
            }
        }
        let renderer = self.renderer.as_mut().unwrap();
        renderer.draw(&self.snapshot, &visible, size)?;
        Ok(&mut renderer.gpu)
    }

    /// 播放到 `time`（秒）時，先在背景打開快要開始的片段，換片段時才不會停頓。
    pub fn prepare_ahead(&mut self, time: f64) {
        for track in 0..self.snapshot.tracks.len() {
            let clips = &self.snapshot.tracks[track].clips;
            let Some(next) = clips.iter().position(|c| time < c.start && c.start <= time + PREPARE_AHEAD) else { continue };
            let is_ready = |r: &Renderer| r.upcoming.get(&track).is_some_and(|u| u.clip == next);
            if self.renderer.as_ref().is_none_or(is_ready) {
                continue;
            }
            let start = clips[next].start + TIME_TOLERANCE;
            let current = clips.iter().position(|c| c.start <= time && time < c.start + c.duration);
            let continues = current.is_some_and(|c| clips[c].source_key(track) == clips[next].source_key(track));
            let current = current.filter(|_| continues).and_then(|c| self.locate(track, c, start));
            let Some(reading) = self.locate(track, next, start) else { continue };
            // 分割後沒有移動的片段，目前的解碼器直接往下就可以了
            if current.is_some_and(|c| c.path == reading.path && (0.0..0.1).contains(&(reading.time - c.time))) {
                continue;
            }
            if reading.backward.is_none()
                && let Some(renderer) = &mut self.renderer
            {
                renderer.open_ahead(track, next, reading);
            }
        }
    }
}

impl Renderer {
    fn new(gpu: Gpu) -> Self {
        Self { sources: HashMap::new(), upcoming: HashMap::new(), luts: LutCache::default(), gpu }
    }

    fn open_ahead(&mut self, track: usize, clip: usize, Reading { path, time, .. }: Reading) {
        let device = self.gpu.decoder().cloned();
        let source = path.clone();
        let opening = std::thread::spawn(move || {
            let mut video = VideoSource::open_with(&source, device.as_ref())?;
            video.frame_at(time)?;
            Ok(video)
        });
        self.upcoming.insert(track, Upcoming { clip, path, opening });
    }

    /// 片段開始時，改用先在背景打開的素材。還沒打開完就等它，不會比重新打開慢。
    fn take_upcoming(&mut self, track: usize, clip: usize, key: &SourceKey, reading: &Reading) {
        if self.upcoming.get(&track).is_none_or(|u| u.clip != clip) {
            return;
        }
        let Some(Upcoming { path, opening, .. }) = self.upcoming.remove(&track) else { return };
        // 失敗時照原本的方式打開，並顯示原因
        if path == reading.path
            && let Ok(Ok(video)) = opening.join()
        {
            let source = OpenSource { path, reader: Reader::Forward(video), texture: None, scaler: Scaler::default() };
            self.sources.insert(key.clone(), source);
        }
    }

    fn release_unused(&mut self, snapshot: &TimelineSnapshot) {
        // 片段的順序可能不同了
        self.upcoming.clear();
        let used = snapshot.source_keys();
        self.sources.retain(|key, _| used.contains(key));
        let clips = snapshot.tracks.iter().flat_map(|t| &t.clips);
        self.luts.retain(&clips.filter_map(|c| Some(c.color.as_ref()?.lut.as_ref()?.path.as_str())).collect());
    }

    /// 由下往上畫出 `visible`（由上往下排列）
    fn draw(&mut self, snapshot: &TimelineSnapshot, visible: &[Visible], size: (u32, u32)) -> Result<(), String> {
        self.gpu.begin(size.0, size.1)?;
        for layer in visible.iter().rev() {
            match layer {
                Visible::Missing => self.gpu.draw_black(),
                Visible::Clip { track, clip, placement } => {
                    let clip = &snapshot.tracks[*track].clips[*clip];
                    let source = self.sources.get(&clip.source_key(*track)).and_then(|s| s.texture.as_ref());
                    let Some((_, source)) = source else { continue };
                    let lut = clip.color.as_ref().and_then(|a| a.lut.as_ref()).filter(|lut| lut.strength > 0.0);
                    let lut = lut.and_then(|lut| match self.luts.get(&self.gpu, &lut.path) {
                        Ok(texture) => Some((texture, (lut.strength / 100.0).min(1.0))),
                        Err(message) => {
                            // 遺失或損壞的 LUT 就略過，其他調整照常
                            eprintln!("{message}");
                            None
                        }
                    });
                    self.gpu.draw(&Layer {
                        source,
                        crop: clip.crop,
                        placement: *placement,
                        mask: clip.mask.as_ref(),
                        color: clip.color.as_ref(),
                        lut,
                    });
                }
            }
        }
        Ok(())
    }

    /// 準備一個片段的畫面。回傳要畫的東西，以及它是不是蓋住整個畫面。
    fn prepare(
        &mut self,
        track: usize,
        index: usize,
        clip: &ClipSnapshot,
        reading: Option<Reading>,
        size: (u32, u32),
    ) -> Result<(Option<Visible>, bool), String> {
        let missing = Ok((Some(Visible::Missing), true));
        let Some(reading) = reading else { return missing };
        let key = clip.source_key(track);
        self.take_upcoming(track, index, &key, &reading);
        // 換成別的倒放檔時要重新打開
        if self.sources.get(&key).is_some_and(|s| s.path != reading.path) {
            self.sources.remove(&key);
        }
        let source = match self.sources.entry(key) {
            Entry::Occupied(e) => e.into_mut(),
            Entry::Vacant(e) => match OpenSource::open(&self.gpu, &reading) {
                Ok(source) => e.insert(source),
                Err(message) => {
                    // 遺失的素材是黑屏。不記住失敗，檔案放回來後就恢復正常
                    eprintln!("{message}");
                    return missing;
                }
            },
        };
        let source_size = reading.size.unwrap_or_else(|| source.reader.size());
        let placement = Placement::new(source_size, &clip.crop, &clip.transform, size);
        if placement.is_outside(size) {
            return Ok((None, false));
        }
        source.load(&self.gpu, reading.time)?;
        let has_alpha = source.texture.as_ref().is_some_and(|(_, t)| t.has_alpha);
        let covers = placement.covers(size) && clip.mask.is_none() && !has_alpha;
        Ok((Some(Visible::Clip { track, clip: index, placement }), covers))
    }
}

#[cfg(test)]
mod shape_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::Lut;
    use crate::test_support::{INVERT_CUBE, TempDir, fixture};
    use std::path::Path;

    fn clip(name: &str, start: f64, duration: f64) -> ClipSnapshot {
        ClipSnapshot {
            path: fixture(name).to_string_lossy().into_owned(),
            start,
            source_start: 0.0,
            duration,
            ..Default::default()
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

    /// 需要顯示卡：`cargo test gpu -- --ignored`
    #[test]
    #[ignore = "需要能解碼 HEVC 的顯示卡"]
    fn the_gpu_gives_the_same_picture_as_warp() {
        for (name, deep) in [("bars_1080p_hevc10.mp4", true), ("moving_1080p_hevc.mp4", false)] {
            for reversed in [false, true] {
                let clip = || ClipSnapshot { reversed, ..clip(name, 0.0, 1.0) };
                let snapshot = || TimelineSnapshot { tracks: vec![track(vec![clip()])] };
                let mut warp = Compositor::default();
                warp.set_timeline(snapshot());
                let mut gpu = Compositor::on_hardware(Output::PREVIEW);
                gpu.set_timeline(snapshot());
                for time in [0.0, 0.04, 0.5, 0.2, 0.9] {
                    let (a, b) = (warp.compose(time).unwrap(), gpu.compose(time).unwrap());
                    let difference = a.data.iter().zip(&b.data).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
                    assert!(difference <= 2, "{name} {time} 秒差了 {difference}（10-bit：{deep}，倒放：{reversed}）");
                }
            }
        }
    }

    #[test]
    fn clips_opened_ahead_show_the_same_picture() {
        // 同一個素材跳到別的地方、換素材，以及直接接續的片段
        let part = |start, source_start| ClipSnapshot { source_start, ..clip("red_then_blue_64x36_2s.mp4", start, 0.5) };
        let clips = vec![part(0.0, 0.2), part(0.5, 1.4), clip("lime_48x36_2s.mp4", 1.0, 0.5), part(1.5, 0.1), part(2.0, 0.6)];
        let snapshot = TimelineSnapshot { tracks: vec![track(clips)] };
        let mut compositor = Compositor::default();
        compositor.set_timeline(snapshot.clone());
        let colors = [[255, 0, 0], [0, 0, 255], [0, 255, 0], [255, 0, 0], [255, 0, 0]];
        for i in 0..72 {
            let time = f64::from(i) / 30.0;
            let frame = compositor.compose(time).unwrap();
            assert_color(&frame, frame.width / 2, frame.height / 2, colors[(time / 0.5) as usize]);
            compositor.prepare_ahead(time);
        }
        // 先打開後跳到別的地方，或改變了片段
        for time in [0.1, 0.9, 0.4, 1.2, 0.0] {
            compositor.prepare_ahead(time);
            compositor.set_timeline(snapshot.clone());
            let frame = compositor.compose(time).unwrap();
            assert_color(&frame, frame.width / 2, frame.height / 2, colors[(time / 0.5) as usize]);
            compositor.prepare_ahead(time);
        }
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

    /// 和 RGBA 的畫面用 BT.709 有限範圍的公式算出來的 YUV 相同
    #[test]
    fn yuv_for_the_encoder_matches_the_rgba_picture() {
        let output = Output { width: 320, height: 180, ..Output::PREVIEW };
        let mut compositor = compositor_with(output, clip("bars_1080p_hevc10.mp4", 0.0, 0.2));
        let image = compositor.compose(0.1).unwrap();
        // 比畫面大，多的部分要重複邊緣
        let (width, height) = (328, 184);
        let rgb = |x: i32, y: i32| {
            let [r, g, b, _] = image.pixel(x.clamp(0, 319) as u32, y.clamp(0, 179) as u32);
            [r, g, b].map(f64::from)
        };
        let luma = |[r, g, b]: [f64; 3]| 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let nv12 = compositor.compose_yuv(0.1, (width, height), Pixel::NV12).unwrap();
        let planar = compositor.compose_yuv(0.1, (width, height), Pixel::YUV420P).unwrap();
        let near = |actual: u8, expected: f64| (f64::from(actual) - expected).abs() <= 1.5;
        for y in 0..height as i32 {
            for x in 0..width as i32 {
                let expected = 16.0 + luma(rgb(x, y)) * 219.0 / 255.0;
                for frame in [&nv12, &planar] {
                    let actual = frame.data(0)[y as usize * frame.stride(0) + x as usize];
                    assert!(near(actual, expected), "({x}, {y}) 的 Y 是 {actual}，應該是 {expected:.1}");
                }
            }
        }
        for y in 0..height as i32 / 2 {
            for x in 0..width as i32 / 2 {
                // 取樣位置靠左：左右 1:2:1，上下平均
                let mut color = [0.0; 3];
                for (dx, weight) in [(-1, 1.0), (0, 2.0), (1, 1.0)] {
                    for dy in 0..2 {
                        let pixel = rgb(x * 2 + dx, y * 2 + dy);
                        color.iter_mut().zip(pixel).for_each(|(sum, c)| *sum += c * weight / 8.0);
                    }
                }
                let [r, _, b] = color;
                let u = 128.0 + (b - luma(color)) / 1.8556 * 224.0 / 255.0;
                let v = 128.0 + (r - luma(color)) / 1.5748 * 224.0 / 255.0;
                let (x, y) = (x as usize, y as usize);
                let at = y * nv12.stride(1) + x * 2;
                let interleaved = [nv12.data(1)[at], nv12.data(1)[at + 1]];
                let separate = [1, 2].map(|plane| planar.data(plane)[y * planar.stride(plane) + x]);
                assert_eq!(interleaved, separate, "({x}, {y})");
                assert!(near(separate[0], u) && near(separate[1], v), "({x}, {y})：{separate:?}，應該是 {u:.1}、{v:.1}");
            }
        }
    }
}
