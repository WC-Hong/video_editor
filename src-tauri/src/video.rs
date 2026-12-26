//! 開啟影片檔、找到影像串流、解碼任意時間點的畫面。

use ffmpeg_next as ffmpeg;
use ffmpeg::format::{self, Pixel};
use ffmpeg::software::scaling;
use ffmpeg::{codec, frame, media};
use crate::image::RgbaImage;
use std::path::Path;

/// 一個打開的影片檔和它的影像解碼器。
///
/// 會記住上一次解碼到的畫面：連續要求往後一點點的時間點時順著往下解碼，
/// 不必每次都重新 seek。
pub struct VideoSource {
    input: format::context::Input,
    decoder: codec::decoder::Video,
    stream_index: usize,
    /// 每個 pts 單位是幾秒
    time_base: f64,
    /// 估計的每幀長度（秒），幀本身沒記錄長度時使用
    frame_duration: f64,
    duration: f64,
    /// 目前解碼到的畫面，以及它涵蓋的時間範圍 [start, end)
    current: Option<DecodedFrame>,
    /// 已經解出來、但時間在目前要求之後的下一幀
    lookahead: Option<DecodedFrame>,
    /// 從目前位置往後已經沒有封包了
    input_exhausted: bool,
    scaler: Option<(ScalerKey, scaling::Context)>,
}

type ScalerKey = (Pixel, u32, u32, u32, u32);

// SAFETY: FFmpeg 的解碼器和縮放器可以換執行緒使用，只是不能同時被兩個執行緒使用；
// VideoSource 一次只有一個擁有者（Compositor 放在 Mutex 裡）。
unsafe impl Send for VideoSource {}

struct DecodedFrame {
    start: f64,
    end: f64,
    frame: frame::Video,
}

/// 往後超過這麼多秒時，直接 seek 比順著解碼快。
const MAX_FORWARD_DECODE: f64 = 5.0;

impl VideoSource {
    pub fn open(path: &Path) -> Result<Self, String> {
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

        let decoder = codec::context::Context::from_parameters(stream.parameters())
            .and_then(|mut c| {
                // 多執行緒解碼（0 = 依 CPU 核心數自動決定），縮圖和預覽都快很多
                c.set_threading(codec::threading::Config {
                    kind: codec::threading::Type::Frame,
                    count: 0,
                });
                c.decoder().video()
            })
            .map_err(|e| format!("{name}：無法建立影像解碼器（{e}）"))?;

        Ok(Self {
            input,
            decoder,
            stream_index,
            time_base,
            frame_duration,
            duration,
            current: None,
            lookahead: None,
            input_exhausted: false,
            scaler: None,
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

    /// 解碼素材時間 `time`（秒）的畫面，縮放成 `width`×`height` 的 RGBA。
    pub fn rgba_at(&mut self, time: f64, width: u32, height: u32) -> Result<RgbaImage, String> {
        let time = time.clamp(0.0, (self.duration - 1e-6).max(0.0));
        self.decode_until(time)?;
        let current = self
            .current
            .as_ref()
            .ok_or_else(|| format!("{time:.3} 秒沒有可用的畫面"))?;
        let frame = &current.frame;
        let key = (frame.format(), frame.width(), frame.height(), width, height);
        if self.scaler.as_ref().is_none_or(|(k, _)| *k != key) {
            let ctx = scaling::Context::get(
                frame.format(),
                frame.width(),
                frame.height(),
                Pixel::RGBA,
                width,
                height,
                scaling::Flags::BILINEAR,
            )
            .map_err(|e| format!("無法建立縮放器（{e}）"))?;
            self.scaler = Some((key, ctx));
        }
        let (_, scaler) = self.scaler.as_mut().unwrap();
        let mut out = frame::Video::empty();
        scaler.run(frame, &mut out).map_err(|e| format!("縮放失敗（{e}）"))?;
        Ok(rgba_from_frame(&out))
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

        loop {
            let next = match self.lookahead.take() {
                Some(f) => Some(f),
                None => self.receive_frame(),
            };
            if let Some(next) = next {
                if next.start > time && self.current.is_some() {
                    // 下一幀已經超過目標：目前這一幀最接近，下一幀留著之後用。
                    self.lookahead = Some(next);
                    return Ok(());
                }
                let covers = next.start > time || time < next.end;
                self.current = Some(next);
                if covers {
                    return Ok(());
                }
                continue;
            }
            if self.input_exhausted {
                // 解碼器裡已經沒有畫面了，就停在最後一幀。
                return Ok(());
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
        Some(DecodedFrame { start, end, frame })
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
        self.lookahead = None;
        self.input_exhausted = false;
        Ok(())
    }
}

/// 縮放後的 RGBA frame 每列可能有 padding，複製成緊密排列的畫面。
fn rgba_from_frame(frame: &frame::Video) -> RgbaImage {
    let (w, h) = (frame.width(), frame.height());
    let stride = frame.stride(0);
    let src = frame.data(0);
    let row_bytes = w as usize * 4;
    let mut data = Vec::with_capacity(row_bytes * h as usize);
    for row in 0..h as usize {
        data.extend_from_slice(&src[row * stride..row * stride + row_bytes]);
    }
    RgbaImage { width: w, height: h, data }
}
