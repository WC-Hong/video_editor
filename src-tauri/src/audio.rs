//! 開啟影片檔的聲音串流，解碼成固定規格（48 kHz、雙聲道、f32），取得任意時間點的聲音。

use ffmpeg_next as ffmpeg;
use ffmpeg::format::{self, Sample, sample};
use ffmpeg::software::resampling;
use ffmpeg::util::channel_layout::ChannelLayout;
use ffmpeg::{codec, ffi, frame, media};
use std::collections::VecDeque;
use std::path::Path;

/// 預覽聲音固定的取樣率和聲道數，要和前端的 audioPlayer.ts 一致
pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: usize = 2;

/// 往後超過這麼多取樣點時，直接 seek 比順著解碼快。
const MAX_FORWARD_DECODE: i64 = 2 * SAMPLE_RATE as i64;
/// AAC 等格式 seek 後的前幾幀還不正確，所以提早一點開始解碼（秒）。
const PREROLL: f64 = 0.2;
/// 幀記錄的時間和前一幀的結尾差距在這之內時視為連續（容器記錄的時間會有捨入誤差）。
const MAX_TIMESTAMP_JITTER: i64 = SAMPLE_RATE as i64 / 20;

/// 一段解碼後的聲音，`start` 是在素材裡的位置（取樣點）。
struct Segment {
    start: i64,
    /// 交錯排列的雙聲道取樣
    samples: Vec<f32>,
}

impl Segment {
    fn end(&self) -> i64 {
        self.start + (self.samples.len() / CHANNELS) as i64
    }
}

/// 一個打開的影片檔和它的聲音解碼器。連續要求相鄰的範圍時順著往下解碼，不會重新 seek。
pub struct AudioSource {
    input: format::context::Input,
    decoder: codec::decoder::Audio,
    stream_index: usize,
    /// seek 時用來找位置的串流：有影像時用影像，因為有些格式只有影像的索引
    seek_stream_index: usize,
    /// 每個 pts 單位是幾秒
    time_base: f64,
    resampler: Option<resampling::Context>,
    /// 已經解碼、還沒用到的聲音，依時間排序
    segments: VecDeque<Segment>,
    /// 從這個位置開始的聲音都還拿得到；更早的要重新 seek
    origin: i64,
    /// 已經解碼到的位置；seek 後還沒解出第一幀時是 None
    decoded_until: Option<i64>,
    /// 已經把所有封包送進解碼器
    draining: bool,
    /// 沒有更多聲音了
    exhausted: bool,
}

// SAFETY: FFmpeg 的解碼器和重新取樣器可以換執行緒使用，只是不能同時被兩個執行緒使用；
// AudioSource 一次只有一個擁有者（AudioMixer 放在 Mutex 裡）。
unsafe impl Send for AudioSource {}

impl AudioSource {
    /// 打開影片檔的聲音。沒有聲音串流時回傳 `None`。
    pub fn open(path: &Path) -> Result<Option<Self>, String> {
        let name = path.display();
        let mut input = format::input(path).map_err(|e| format!("{name}：FFmpeg 無法開啟（{e}）"))?;
        let Some(stream) = input.streams().best(media::Type::Audio) else {
            return Ok(None);
        };
        let stream_index = stream.index();
        let time_base = f64::from(stream.time_base());
        let decoder = codec::context::Context::from_parameters(stream.parameters())
            .and_then(|c| c.decoder().audio())
            .map_err(|e| format!("{name}：無法建立聲音解碼器（{e}）"))?;
        let seek_stream_index = input
            .streams()
            .best(media::Type::Video)
            .map_or(stream_index, |s| s.index());

        // 只需要聲音的封包，其他串流不用從硬碟讀出來
        for mut stream in input.streams_mut() {
            if stream.index() != stream_index {
                // SAFETY: stream 指向 input 裡有效的 AVStream，這裡只改它的 discard 設定。
                unsafe { (*stream.as_mut_ptr()).discard = ffi::AVDiscard::AVDISCARD_ALL };
            }
        }

        Ok(Some(Self {
            input,
            decoder,
            stream_index,
            seek_stream_index,
            time_base,
            resampler: None,
            segments: VecDeque::new(),
            origin: 0,
            decoded_until: None,
            draining: false,
            exhausted: false,
        }))
    }

    /// 把從素材位置 `start`（取樣點）開始的聲音加到 `out`（交錯的雙聲道）。
    /// 素材在那個時間沒有聲音的部分不會改變 `out`。
    pub fn add_to(&mut self, start: i64, out: &mut [f32]) -> Result<(), String> {
        let end = start + (out.len() / CHANNELS) as i64;
        let reachable = self.decoded_until.unwrap_or(self.origin).saturating_add(MAX_FORWARD_DECODE);
        if start < self.origin || (start > reachable && !self.exhausted) {
            self.seek(start)?;
        }
        while !self.exhausted && self.decoded_until.is_none_or(|t| t < end) {
            self.decode_next(start);
        }

        for segment in &self.segments {
            let from = segment.start.max(start);
            let to = segment.end().min(end);
            if from >= to {
                continue;
            }
            let count = (to - from) as usize * CHANNELS;
            let src = (from - segment.start) as usize * CHANNELS;
            let dst = (from - start) as usize * CHANNELS;
            for (o, s) in out[dst..dst + count].iter_mut().zip(&segment.samples[src..src + count]) {
                *o += s;
            }
        }

        self.origin = end;
        while self.segments.front().is_some_and(|s| s.end() <= end) {
            self.segments.pop_front();
        }
        Ok(())
    }

    fn seek(&mut self, start: i64) -> Result<(), String> {
        let seconds = (start as f64 / f64::from(SAMPLE_RATE) - PREROLL).max(0.0);
        let stream = self
            .input
            .stream(self.seek_stream_index)
            .ok_or_else(|| "找不到串流".to_string())?;
        let ts = (seconds / f64::from(stream.time_base())) as i64;
        let index = self.seek_stream_index as i32;
        // SAFETY: input 是有效的 AVFormatContext，index 是它裡面的串流。
        let result = unsafe {
            let ctx = self.input.as_mut_ptr();
            match ffi::avformat_seek_file(ctx, index, i64::MIN, ts, ts, 0) {
                // 第一個關鍵影格比目標晚時，改成從它開始
                e if e < 0 => ffi::avformat_seek_file(ctx, index, i64::MIN, ts, i64::MAX, 0),
                ok => ok,
            }
        };
        if result < 0 {
            return Err(format!("聲音 seek 失敗（{}）", ffmpeg::Error::from(result)));
        }
        self.decoder.flush();
        self.resampler = None;
        self.segments.clear();
        self.origin = start;
        self.decoded_until = None;
        self.draining = false;
        self.exhausted = false;
        Ok(())
    }

    /// 解碼下一幀。`needed_from` 之前的聲音用不到，不保留。
    fn decode_next(&mut self, needed_from: i64) {
        loop {
            let mut frame = frame::Audio::empty();
            if self.decoder.receive_frame(&mut frame).is_ok() {
                if let Err(e) = self.push_frame(&mut frame, needed_from) {
                    eprintln!("聲音轉換失敗，略過這一幀：{e}");
                }
                return;
            }
            if self.draining {
                self.flush_resampler(needed_from);
                self.exhausted = true;
                return;
            }
            let index = self.stream_index;
            let packet = self.input.packets().find(|(s, _)| s.index() == index).map(|(_, p)| p);
            match packet {
                Some(packet) => {
                    // 壞掉的封包就跳過，繼續往下解。
                    let _ = self.decoder.send_packet(&packet);
                }
                None => {
                    self.draining = true;
                    let _ = self.decoder.send_eof();
                }
            }
        }
    }

    fn push_frame(&mut self, frame: &mut frame::Audio, needed_from: i64) -> Result<(), ffmpeg::Error> {
        // 有些檔案只記錄聲道數，沒有記錄聲道配置
        if frame.channel_layout().is_empty() {
            frame.set_channel_layout(ChannelLayout::default(i32::from(frame.channels())));
        }

        let timestamp = frame
            .timestamp()
            .map(|ts| (ts as f64 * self.time_base * f64::from(SAMPLE_RATE)).round() as i64);
        // 時間和前一幀不連續時（檔案中間有一段沒有聲音），從新的時間重新開始
        let restart_at = match (self.decoded_until, timestamp) {
            (None, ts) => Some(ts.unwrap_or(0)),
            (Some(until), Some(ts)) => {
                let expected = until + self.resampler.as_ref().and_then(|r| r.delay()).map_or(0, |d| d.output);
                (ts > expected + MAX_TIMESTAMP_JITTER).then_some(ts)
            }
            (Some(_), None) => None,
        };
        if let Some(start) = restart_at {
            if self.decoded_until.is_some() {
                self.flush_resampler(needed_from);
            }
            self.resampler = None;
            self.decoded_until = Some(start);
        }

        let (format, layout, rate) = (frame.format(), frame.channel_layout(), frame.rate());
        let resampler = match &mut self.resampler {
            Some(r)
                if r.input().format == format && r.input().channel_layout == layout && r.input().rate == rate =>
            {
                r
            }
            slot => {
                // 單聲道自己複製到左右兩邊：FFmpeg 轉成雙聲道時會變小聲
                let out_layout = if frame.channels() == 1 { ChannelLayout::MONO } else { ChannelLayout::STEREO };
                slot.insert(resampling::Context::get(
                    format,
                    layout,
                    rate,
                    Sample::F32(sample::Type::Packed),
                    out_layout,
                    SAMPLE_RATE,
                )?)
            }
        };
        let delay = resampler.delay().map_or(0, |d| d.output.max(0) as usize);
        let capacity = delay + frame.samples() * SAMPLE_RATE as usize / rate.max(1) as usize + 64;
        let mut out = frame::Audio::new(resampler.output().format, capacity, resampler.output().channel_layout);
        resampler.run(frame, &mut out)?;
        self.push_samples(&out, needed_from);
        Ok(())
    }

    /// 取出重新取樣器裡剩下的聲音。
    fn flush_resampler(&mut self, needed_from: i64) {
        let Some(resampler) = &mut self.resampler else { return };
        let Some(delay) = resampler.delay() else { return };
        let output = *resampler.output();
        let mut out = frame::Audio::new(output.format, delay.output as usize + 64, output.channel_layout);
        if resampler.flush(&mut out).is_ok() {
            self.push_samples(&out, needed_from);
        }
    }

    /// 接在 `decoded_until` 後面。
    fn push_samples(&mut self, out: &frame::Audio, needed_from: i64) {
        if out.samples() == 0 {
            return;
        }
        let data = out.plane::<f32>(0);
        let samples = if out.channels() == 1 {
            data.iter().flat_map(|&s| [s; CHANNELS]).collect()
        } else {
            data.to_vec()
        };
        let segment = Segment { start: self.decoded_until.unwrap_or(0), samples };
        self.decoded_until = Some(segment.end());
        if segment.end() > needed_from {
            self.segments.push_back(segment);
        }
    }
}
