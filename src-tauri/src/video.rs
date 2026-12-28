//! 開啟影片檔、找到影像串流、解碼任意時間點的畫面。

use ffmpeg_next as ffmpeg;
use ffmpeg::format;
use ffmpeg::{codec, frame, media};
use crate::color;
use crate::hwdecode;
use crate::image::RgbaImage;
use crate::scale::Scaler;
use std::collections::VecDeque;
use std::path::Path;

/// 一個打開的影片檔和它的影像解碼器。
///
/// 會記住上一次解碼到的畫面：連續要求往後一點點的時間點時順著往下解碼，
/// 不必每次都重新 seek。
pub struct VideoSource {
    input: format::context::Input,
    decoder: codec::decoder::Video,
    /// 正在用顯示卡解碼。遇到問題時改用 CPU，之後不再改回來
    hardware: bool,
    stream_index: usize,
    /// 每個 pts 單位是幾秒
    time_base: f64,
    /// 估計的每幀長度（秒），幀本身沒記錄長度時使用
    frame_duration: f64,
    duration: f64,
    /// 目前解碼到的畫面，以及它涵蓋的時間範圍 [start, end)
    current: Option<DecodedFrame>,
    /// 已經解出來、但時間在目前要求之後的畫面，依時間排序
    lookahead: VecDeque<DecodedFrame>,
    /// 從目前位置往後已經沒有封包了
    input_exhausted: bool,
    decoded_count: u64,
    scaler: Scaler,
}

// SAFETY: FFmpeg 的解碼器可以換執行緒使用，只是不能同時被兩個執行緒使用；
// VideoSource 一次只有一個擁有者（Compositor 放在 Mutex 裡）。
unsafe impl Send for VideoSource {}

pub struct DecodedFrame {
    start: f64,
    end: f64,
    /// 這個影片檔解出來的第幾幀，不會重複
    pub id: u64,
    pub frame: frame::Video,
}

impl DecodedFrame {
    /// 同一幀，內容換成處理過的 `frame`
    pub fn with(&self, frame: frame::Video) -> Self {
        Self { frame, ..*self }
    }
}

/// 往後超過這麼多秒時，直接 seek 比順著解碼快。
const MAX_FORWARD_DECODE: f64 = 5.0;
/// 有些格式（例如 MKV）的時間只精確到毫秒，幀記錄的開始時間最多晚半毫秒。
const TIMESTAMP_ROUNDING: f64 = 0.0006;

/// 有透明的 WebM 要用的解碼器；FFmpeg 預設的 VP8 和 VP9 解碼器會丟掉透明的部分。
fn alpha_decoder(stream: &format::stream::Stream<'_>) -> Option<ffmpeg::Codec> {
    if stream.metadata().get("alpha_mode") != Some("1") {
        return None;
    }
    match stream.parameters().id() {
        codec::Id::VP8 => codec::decoder::find_by_name("libvpx"),
        codec::Id::VP9 => codec::decoder::find_by_name("libvpx-vp9"),
        _ => None,
    }
}

/// 用 CPU 解碼的解碼器
fn software_decoder(stream: &format::stream::Stream<'_>) -> Result<codec::decoder::Video, String> {
    codec::context::Context::from_parameters(stream.parameters())
        .and_then(|mut c| {
            // 多執行緒解碼（0 = 依 CPU 核心數自動決定），縮圖和預覽都快很多
            c.set_threading(codec::threading::Config {
                kind: codec::threading::Type::Frame,
                count: 0,
            });
            match alpha_decoder(stream) {
                Some(codec) => c.decoder().open_as(codec)?.video(),
                None => c.decoder().video(),
            }
        })
        .map_err(|e| format!("無法建立影像解碼器（{e}）"))
}

impl VideoSource {
    /// 打開影片檔。可以的話用顯示卡解碼，不行時用 CPU。
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::open_with(path, hwdecode::Device::shared())
    }

    /// 用指定的顯示卡裝置解碼；沒有裝置，或它不支援這支影片時用 CPU。
    pub fn open_with(path: &Path, device: Option<&hwdecode::Device>) -> Result<Self, String> {
        let name = path.display();
        let input = format::input(path).map_err(|e| format!("{name}：FFmpeg 無法開啟（{e}）"))?;

        // 圖片也會被 FFmpeg 當成只有一幀的影像串流，v1 的素材只支援影片。
        let format_name = input.format().name().to_owned();
        if format_name.starts_with("image2") || format_name.ends_with("_pipe") {
            return Err(format!("{name}：不是影片（{format_name}）"));
        }

        let stream = input
            .streams()
            .best(media::Type::Video)
            .ok_or_else(|| format!("{name}：沒有影像串流"))?;
        let stream_index = stream.index();
        let time_base = f64::from(stream.time_base());
        let rate = stream.avg_frame_rate();
        let frame_duration = if rate.numerator() > 0 && rate.denominator() > 0 {
            1.0 / f64::from(rate)
        } else {
            1.0 / 30.0
        };
        let duration = if stream.duration() > 0 {
            stream.duration() as f64 * time_base
        } else if input.duration() > 0 {
            input.duration() as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE)
        } else {
            0.0
        };
        if duration <= 0.0 {
            return Err(format!("{name}：無法取得影片時長"));
        }

        // 顯示卡解碼不支援透明
        let hardware_decoder = device
            .filter(|_| alpha_decoder(&stream).is_none())
            .and_then(|device| hwdecode::open(stream.parameters(), device));
        let hardware = hardware_decoder.is_some();
        let decoder = match hardware_decoder {
            Some(decoder) => decoder,
            None => software_decoder(&stream).map_err(|e| format!("{name}：{e}"))?,
        };

        Ok(Self {
            input,
            decoder,
            hardware,
            stream_index,
            time_base,
            frame_duration,
            duration,
            current: None,
            lookahead: VecDeque::new(),
            input_exhausted: false,
            decoded_count: 0,
            scaler: Scaler::default(),
        })
    }

    /// 時長（秒）
    pub fn duration(&self) -> f64 {
        self.duration
    }

    pub fn width(&self) -> u32 {
        self.decoder.width()
    }

    pub fn height(&self) -> u32 {
        self.decoder.height()
    }

    pub fn has_audio(&self) -> bool {
        self.input.streams().best(media::Type::Audio).is_some()
    }

    /// 素材時間 `time`（秒）的畫面，縮放成 `width`×`height`，黑色背景。給縮圖使用。
    pub fn rgba_at(&mut self, time: f64, width: u32, height: u32) -> Result<RgbaImage, String> {
        Ok(color::to_rgba(&self.deep_rgb_at(time, width, height)?))
    }

    /// 素材時間 `time`（秒）的畫面，直接從原始畫面縮放成 `width`×`height` 的 16-bit RGB（`scale::DEEP_RGB`）。
    pub fn deep_rgb_at(&mut self, time: f64, width: u32, height: u32) -> Result<frame::Video, String> {
        self.frame_at(time)?;
        let current = self.current.as_mut().ok_or("沒有可用的畫面")?;
        // 中間跳過的畫面不用從顯示卡複製出來
        if hwdecode::is_hardware(&current.frame) {
            current.frame = hwdecode::download(&current.frame)?;
        }
        self.scaler.to_deep_rgb(&current.frame, width, height)
    }

    /// 素材時間 `time`（秒）的畫面，沒有經過任何處理。用顯示卡解碼時，畫面還在顯示卡裡。
    pub fn frame_at(&mut self, time: f64) -> Result<&DecodedFrame, String> {
        let time = (time + TIMESTAMP_ROUNDING).clamp(0.0, (self.duration - 1e-6).max(0.0));
        if let Err(e) = self.load_frame(time) {
            if !self.hardware {
                return Err(e);
            }
            eprintln!("顯示卡解碼失敗，改用 CPU（{e}）");
            self.use_software()?;
            self.load_frame(time)?;
        }
        self.current.as_ref().ok_or_else(|| format!("{time:.3} 秒沒有可用的畫面"))
    }

    /// 讓 `self.current` 是 `time` 的畫面。
    fn load_frame(&mut self, time: f64) -> Result<(), String> {
        let previous = self.current.as_ref().map(|c| c.start);
        self.decode_until(time)?;
        if let (true, Some(previous)) = (self.hardware, previous) {
            self.read_ahead(previous);
        }
        match self.current {
            Some(_) => Ok(()),
            None => Err(format!("{time:.3} 秒沒有可用的畫面")),
        }
    }

    /// 正在往後播放時，先讓顯示卡解碼下一次會要的畫面。顯示卡在背景解碼，這裡不用等它，
    /// 下次來拿時通常已經解完了。`previous` 是上一次的畫面的時間。
    fn read_ahead(&mut self, previous: f64) {
        let Some(current) = &self.current else { return };
        let advanced = ((current.start - previous) / self.frame_duration).round();
        if !(1.0..=hwdecode::MAX_READ_AHEAD as f64).contains(&advanced) {
            return;
        }
        // 多一幀才能知道下一次的畫面到哪裡結束
        let count = (advanced as usize + 1).min(hwdecode::MAX_READ_AHEAD);
        while self.lookahead.len() < count {
            let Some(next) = self.decode_next() else { return };
            self.lookahead.push_back(next);
        }
    }

    /// 改用 CPU 解碼，下次會從關鍵影格重新開始。
    fn use_software(&mut self) -> Result<(), String> {
        let stream = self.input.stream(self.stream_index).ok_or("沒有影像串流")?;
        self.decoder = software_decoder(&stream)?;
        self.hardware = false;
        self.current = None;
        self.lookahead.clear();
        Ok(())
    }

    /// 讓 `self.current` 變成涵蓋 `time` 的那一幀（或之前最接近的一幀）。
    fn decode_until(&mut self, time: f64) -> Result<(), String> {
        let can_decode_forward = match &self.current {
            Some(c) if c.start <= time && time < c.end => return Ok(()),
            Some(c) => time > c.start && time - c.start <= MAX_FORWARD_DECODE,
            None => false,
        };
        if !can_decode_forward {
            self.seek(time)?;
        }

        // 解碼器裡已經沒有畫面時，就停在最後一幀。
        while let Some(next) = self.lookahead.pop_front().or_else(|| self.decode_next()) {
            if self.hardware && !hwdecode::is_hardware(&next.frame) {
                // 顯示卡不支援這支影片
                self.use_software()?;
                return self.decode_until(time);
            }
            if next.start > time && self.current.is_some() {
                // 下一幀已經超過目標：目前這一幀最接近，下一幀留著之後用。
                self.lookahead.push_front(next);
                return Ok(());
            }
            let covers = next.start > time || time < next.end;
            self.current = Some(next);
            if covers {
                return Ok(());
            }
        }
        Ok(())
    }

    /// 解碼下一幀。已經到影片結尾時是 None。
    fn decode_next(&mut self) -> Option<DecodedFrame> {
        loop {
            if let Some(frame) = self.receive_frame() {
                return Some(frame);
            }
            if self.input_exhausted {
                return None;
            }
            match self.next_packet() {
                Some(packet) => {
                    // 壞掉的封包就跳過，繼續往下解。
                    let _ = self.decoder.send_packet(&packet);
                }
                None => {
                    self.input_exhausted = true;
                    let _ = self.decoder.send_eof();
                }
            }
        }
    }

    fn receive_frame(&mut self) -> Option<DecodedFrame> {
        let mut frame = frame::Video::empty();
        self.decoder.receive_frame(&mut frame).ok()?;
        let start = frame.timestamp().unwrap_or(0) as f64 * self.time_base;
        let len = frame.duration() as f64 * self.time_base;
        let end = start + if len > 0.0 { len } else { self.frame_duration };
        self.decoded_count += 1;
        Some(DecodedFrame { start, end, id: self.decoded_count, frame })
    }

    fn next_packet(&mut self) -> Option<ffmpeg::Packet> {
        let index = self.stream_index;
        self.input
            .packets()
            .find(|(stream, _)| stream.index() == index)
            .map(|(_, packet)| packet)
    }

    fn seek(&mut self, time: f64) -> Result<(), String> {
        let ts = (time * f64::from(ffmpeg::ffi::AV_TIME_BASE)) as i64;
        self.input.seek(ts, ..ts + 1).map_err(|e| format!("seek 失敗（{e}）"))?;
        self.decoder.flush();
        self.current = None;
        self.lookahead.clear();
        self.input_exhausted = false;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::fixture;

    /// 沒有顯示卡的電腦會自動改用 CPU，所以仍然會通過
    #[test]
    fn hardware_and_software_decoding_give_the_same_picture() {
        let path = fixture("bars_1080p_hevc10.mp4");
        let mut any = VideoSource::open(&path).unwrap();
        let mut software = VideoSource::open_with(&path, None).unwrap();
        // 往後、跳過中間的畫面、往回和最後一幀
        for time in [0.0, 0.04, 0.5, 0.2, 5.0] {
            let [a, b] = [&mut any, &mut software].map(|s| s.rgba_at(time, 640, 360).unwrap());
            assert!(a.data == b.data, "{time} 秒的畫面不同");
        }
    }

    #[test]
    fn playing_through_a_moving_video_gives_the_same_frames_as_the_cpu() {
        let path = fixture("moving_1080p_hevc.mp4");
        let mut any = VideoSource::open(&path).unwrap();
        let mut software = VideoSource::open_with(&path, None).unwrap();
        // 每次前進 2 幀，中間往回跳一次，最後播到結尾
        for time in (0..20).chain(5..32).map(|i| f64::from(i) / 30.0) {
            let [a, b] = [&mut any, &mut software].map(|s| s.rgba_at(time, 320, 180).unwrap());
            assert!(a.data == b.data, "{time} 秒的畫面不同");
        }
    }

    /// 需要顯示卡：`cargo test gpu -- --ignored`
    #[test]
    #[ignore = "需要能解碼 HEVC 的顯示卡"]
    fn large_videos_are_decoded_by_the_gpu() {
        let mut source = VideoSource::open(&fixture("bars_1080p_hevc10.mp4")).unwrap();
        source.rgba_at(0.5, 640, 360).unwrap();
        assert!(source.hardware);
    }

    #[test]
    fn switching_to_the_cpu_halfway_continues_at_the_same_place() {
        let path = fixture("bars_1080p_hevc10.mp4");
        let mut source = VideoSource::open(&path).unwrap();
        source.rgba_at(0.5, 64, 36).unwrap();
        source.use_software().unwrap();
        let expected = VideoSource::open_with(&path, None).unwrap().rgba_at(0.6, 64, 36).unwrap();
        assert!(source.rgba_at(0.6, 64, 36).unwrap().data == expected.data);
    }
}
