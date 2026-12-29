//! 把合成的畫面和混音編碼，寫進影片檔。

use super::hevc_metadata::HevcMetadata;
use super::{AudioCodec, VideoCodec};
use crate::audio::{CHANNELS, SAMPLE_RATE};
use crate::compose::Compositor;
use crate::mix::AudioMixer;
use crate::scale::{Scaler, is_rgb};
use ffmpeg_next as ffmpeg;
use ffmpeg::format::{self, Pixel, Sample, sample};
use ffmpeg::util::channel_layout::ChannelLayout;
use ffmpeg::{Dictionary, Packet, Rational, codec, color, frame};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// 每幾秒至少有一個關鍵影格，播放器才能快速跳轉
pub const KEYFRAME_SECONDS: u32 = 2;
const AUDIO_BIT_RATE: usize = 192_000;
/// 編碼器不限制一次要幾個取樣點時使用
const DEFAULT_AUDIO_FRAME: usize = 1024;

/// 影片檔，把各個串流的封包交錯寫入
pub struct Muxer<'a> {
    output: format::context::Output,
    cancelled: &'a AtomicBool,
}

impl<'a> Muxer<'a> {
    /// format 是 FFmpeg 的輸出格式名稱
    pub fn create(path: &Path, format: &str, cancelled: &'a AtomicBool) -> Result<Self, String> {
        let output = format::output_as(path, format).map_err(|e| format!("無法建立影片檔（{e}）"))?;
        Ok(Self { output, cancelled })
    }

    /// 已經取消時是錯誤，讓匯出停下來。
    pub fn check_cancelled(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Relaxed) { Err("已取消".to_string()) } else { Ok(()) }
    }

    /// 編碼器要不要把標頭放在檔案開頭，而不是每個關鍵影格裡
    fn codec_flags(&self) -> codec::Flags {
        if self.output.format().flags().contains(format::Flags::GLOBAL_HEADER) {
            codec::Flags::GLOBAL_HEADER
        } else {
            codec::Flags::empty()
        }
    }

    /// 新增一個串流，回傳它的編號
    fn add_stream(&mut self, encoder: &codec::Context, time_base: Rational) -> Result<usize, String> {
        let mut stream = self.output.add_stream_with(encoder).map_err(|e| format!("無法建立串流（{e}）"))?;
        stream.set_time_base(time_base);
        Ok(stream.index())
    }

    pub fn write_header(&mut self) -> Result<(), String> {
        self.output.write_header().map(|_| ()).map_err(|e| format!("無法寫入影片檔（{e}）"))
    }

    /// 寫入編碼器目前產生的所有封包，時間以 `time_base` 為單位。
    fn write_packets(
        &mut self,
        encoder: &mut codec::encoder::Encoder,
        stream: usize,
        time_base: Rational,
        mut metadata: Option<&mut HevcMetadata>,
    ) -> Result<(), String> {
        let target = self.output.stream(stream).ok_or("找不到串流")?.time_base();
        loop {
            // 編碼器可能還留著很多幀，最後要全部編碼完才會結束，所以每個封包都要檢查
            self.check_cancelled()?;
            let mut packet = Packet::empty();
            match encoder.receive_packet(&mut packet) {
                Ok(()) => {}
                Err(ffmpeg::Error::Eof) => return Ok(()),
                Err(ffmpeg::Error::Other { errno }) if errno == ffmpeg::error::EAGAIN => return Ok(()),
                Err(e) => return Err(format!("編碼失敗（{e}）")),
            }
            if let Some(metadata) = &mut metadata {
                metadata.apply(&mut packet).map_err(|e| format!("編碼失敗（{e}）"))?;
            }
            packet.set_stream(stream);
            packet.rescale_ts(time_base, target);
            packet.write_interleaved(&mut self.output).map_err(|e| format!("無法寫入影片檔（{e}）"))?;
        }
    }

    pub fn finish(mut self) -> Result<(), String> {
        self.output.write_trailer().map_err(|e| format!("無法寫入影片檔（{e}）"))
    }
}

/// 一種影片編碼器
#[derive(Debug, Clone, Copy)]
pub struct VideoEncoder {
    pub name: &'static str,
    /// 傳給編碼器的格式
    pub format: Pixel,
    pub options: &'static [(&'static str, &'static str)],
    /// 寬高必須是它的倍數。大於 1 時畫面會先補大，再用 HevcMetadata 標示要裁掉的部分。
    pub multiple: u32,
}

/// ADR 0004：LGPL 版的 FFmpeg 裡的 CPU 編碼器
pub const CPU_H264: VideoEncoder =
    VideoEncoder { name: "libopenh264", format: Pixel::YUV420P, options: &[("rc_mode", "bitrate")], multiple: 1 };
pub const CPU_HEVC: VideoEncoder =
    VideoEncoder { name: "libkvazaar", format: Pixel::YUV420P, options: &[], multiple: 8 };
pub const CPU_AV1: VideoEncoder =
    VideoEncoder { name: "libsvtav1", format: Pixel::YUV420P, options: &[], multiple: 1 };

/// 沒有硬體編碼器支援，只用 CPU
pub const RLE: VideoEncoder = VideoEncoder { name: "qtrle", format: Pixel::ARGB, options: &[], multiple: 1 };

/// 依序嘗試的編碼器：NVIDIA、Intel、AMD 的硬體編碼器，最後是 CPU
pub fn video_encoders(codec: VideoCodec) -> Vec<VideoEncoder> {
    let (nvenc, qsv, amf, cpu) = match codec {
        VideoCodec::H264 => ("h264_nvenc", "h264_qsv", "h264_amf", CPU_H264),
        VideoCodec::Hevc => ("hevc_nvenc", "hevc_qsv", "hevc_amf", CPU_HEVC),
        VideoCodec::Av1 => ("av1_nvenc", "av1_qsv", "av1_amf", CPU_AV1),
        VideoCodec::Rle => return vec![RLE],
    };
    let hardware = |name, options| VideoEncoder { name, format: Pixel::NV12, options, multiple: 1 };
    vec![hardware(nvenc, &[("rc", "vbr")]), hardware(qsv, &[]), hardware(amf, &[]), cpu]
}

/// 影片串流的規格
pub struct VideoFormat {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// bit/s；無損時沒有
    pub bit_rate: Option<usize>,
    /// 最多幾幀一個關鍵影格
    pub gop: u32,
    /// 不使用容器預設的編碼標記
    pub codec_tag: Option<[u8; 4]>,
}

pub struct VideoTrack {
    encoder: codec::encoder::video::Encoder,
    stream: usize,
    /// 一幀的時間；每一幀的 pts 是它的編號
    time_base: Rational,
    next_frame: i64,
    choice: VideoEncoder,
    metadata: Option<HevcMetadata>,
    scaler: Scaler,
}

impl VideoTrack {
    /// 使用 `encoders` 裡第一個能啟動的；全部都不行時，錯誤訊息列出每一個的原因。
    pub fn open(muxer: &mut Muxer, encoders: &[VideoEncoder], format: &VideoFormat) -> Result<Self, String> {
        let flags = muxer.codec_flags();
        let mut failures = Vec::new();
        for choice in encoders {
            match open_video_encoder(*choice, format, flags) {
                Ok(encoder) => return Self::new(muxer, *choice, encoder, format),
                Err(e) => failures.push(format!("{}（{e}）", choice.name)),
            }
        }
        Err(format!("無法啟動影片編碼器：{}", failures.join("、")))
    }

    fn new(
        muxer: &mut Muxer,
        choice: VideoEncoder,
        encoder: codec::encoder::video::Encoder,
        format: &VideoFormat,
    ) -> Result<Self, String> {
        let describe = |e: ffmpeg::Error| format!("無法建立影片串流（{e}）");
        let time_base = Rational::new(1, format.fps as i32);
        let index = muxer.add_stream(&encoder, time_base)?;
        let mut stream = muxer.output.stream_mut(index).ok_or("找不到串流")?;
        stream.set_avg_frame_rate(time_base.invert());
        // SAFETY: stream 和它的 codecpar 在這裡都有效。
        unsafe {
            let parameters = (*stream.as_mut_ptr()).codecpar;
            (*parameters).width = format.width as i32;
            (*parameters).height = format.height as i32;
            if let Some(tag) = format.codec_tag {
                (*parameters).codec_tag = u32::from_le_bytes(tag);
            }
        }
        let metadata = if choice.multiple > 1 {
            let crop = (encoder.width() - format.width, encoder.height() - format.height);
            let metadata = HevcMetadata::new(&encoder, time_base, crop).map_err(describe)?;
            metadata.copy_header(&mut stream).map_err(describe)?;
            Some(metadata)
        } else {
            None
        };
        Ok(Self { encoder, stream: index, time_base, next_frame: 0, choice, metadata, scaler: Scaler::default() })
    }

    /// 合成並編碼時間點 `time`（秒）的畫面
    pub fn write(&mut self, muxer: &mut Muxer, compositor: &mut Compositor, time: f64) -> Result<(), String> {
        let format = self.choice.format;
        let frame = if is_rgb(format) {
            self.scaler.to_rgb(&compositor.compose(time)?.to_frame(), format)?
        } else {
            // 編碼器的寬高已經補到 multiple 的倍數
            compositor.compose_yuv(time, (self.encoder.width(), self.encoder.height()), format)?
        };
        self.encode(muxer, frame)
    }

    /// 選到的編碼器要的格式
    pub fn pixel_format(&self) -> Pixel {
        self.choice.format
    }

    /// 編碼下一幀，格式和大小已經是編碼器要的
    pub fn encode(&mut self, muxer: &mut Muxer, mut frame: frame::Video) -> Result<(), String> {
        frame.set_pts(Some(self.next_frame));
        self.next_frame += 1;
        self.encoder.send_frame(&frame).map_err(|e| format!("影片編碼失敗（{e}）"))?;
        self.write_packets(muxer)
    }

    pub fn finish(&mut self, muxer: &mut Muxer) -> Result<(), String> {
        self.encoder.send_eof().map_err(|e| format!("影片編碼失敗（{e}）"))?;
        self.write_packets(muxer)
    }

    fn write_packets(&mut self, muxer: &mut Muxer) -> Result<(), String> {
        muxer.write_packets(&mut self.encoder, self.stream, self.time_base, self.metadata.as_mut())
    }
}


fn open_video_encoder(
    choice: VideoEncoder,
    format: &VideoFormat,
    flags: codec::Flags,
) -> Result<codec::encoder::video::Encoder, ffmpeg::Error> {
    let codec = codec::encoder::find_by_name(choice.name).ok_or(ffmpeg::Error::EncoderNotFound)?;
    let mut context = codec::context::Context::new_with_codec(codec);
    // 0 = 依 CPU 核心數自動決定
    context.set_threading(codec::threading::Config { kind: codec::threading::Type::None, count: 0 });
    context.set_flags(flags);
    let mut encoder = context.encoder().video()?;
    encoder.set_width(format.width.next_multiple_of(choice.multiple));
    encoder.set_height(format.height.next_multiple_of(choice.multiple));
    encoder.set_format(choice.format);
    encoder.set_aspect_ratio((1, 1));
    encoder.set_time_base((1, format.fps as i32));
    encoder.set_frame_rate(Some((format.fps as i32, 1)));
    encoder.set_gop(format.gop);
    if let Some(bit_rate) = format.bit_rate {
        encoder.set_bit_rate(bit_rate);
    }
    if is_rgb(choice.format) {
        encoder.set_colorspace(color::Space::RGB);
        encoder.set_color_range(color::Range::JPEG);
    } else {
        encoder.set_colorspace(color::Space::BT709);
        encoder.set_color_range(color::Range::MPEG);
    }
    encoder.set_color_primaries(color::Primaries::BT709);
    encoder.set_color_transfer_characteristic(color::TransferCharacteristic::BT709);
    let mut options = Dictionary::new();
    for (key, value) in choice.options {
        options.set(key, value);
    }
    encoder.open_as_with(codec, options)
}

pub struct AudioTrack {
    encoder: codec::encoder::audio::Encoder,
    stream: usize,
    /// 編碼器一次要幾個取樣點
    frame_size: usize,
    /// 已經編碼到第幾個取樣點，以及總共有幾個
    next: i64,
    total: i64,
}

impl AudioTrack {
    /// 48 kHz 雙聲道，長度是 `duration` 秒
    pub fn open(muxer: &mut Muxer, codec: AudioCodec, duration: f64) -> Result<Self, String> {
        let encoder =
            open_audio_encoder(codec, muxer.codec_flags()).map_err(|e| format!("無法啟動聲音編碼器（{e}）"))?;
        let stream = muxer.add_stream(&encoder, AUDIO_TIME_BASE)?;
        let frame_size = match encoder.frame_size() {
            0 => DEFAULT_AUDIO_FRAME,
            size => size as usize,
        };
        Ok(Self { encoder, stream, frame_size, next: 0, total: to_samples(duration) })
    }

    /// 編碼到 `end` 秒為止，不足一個聲音影格的留到下一次。
    pub fn write_until(&mut self, muxer: &mut Muxer, mixer: &mut AudioMixer, end: f64) -> Result<(), String> {
        while self.next + self.frame_size as i64 <= to_samples(end).min(self.total) {
            self.write_frame(muxer, mixer, self.frame_size)?;
        }
        Ok(())
    }

    /// 編碼剩下的聲音
    pub fn finish(&mut self, muxer: &mut Muxer, mixer: &mut AudioMixer) -> Result<(), String> {
        while self.next < self.total {
            let samples = (self.total - self.next).min(self.frame_size as i64) as usize;
            self.write_frame(muxer, mixer, samples)?;
        }
        self.encoder.send_eof().map_err(|e| format!("聲音編碼失敗（{e}）"))?;
        muxer.write_packets(&mut self.encoder, self.stream, AUDIO_TIME_BASE, None)
    }

    fn write_frame(&mut self, muxer: &mut Muxer, mixer: &mut AudioMixer, samples: usize) -> Result<(), String> {
        let mut frame = audio_frame(&mixer.mix(self.next, samples), self.encoder.format());
        frame.set_pts(Some(self.next));
        self.next += samples as i64;
        self.encoder.send_frame(&frame).map_err(|e| format!("聲音編碼失敗（{e}）"))?;
        muxer.write_packets(&mut self.encoder, self.stream, AUDIO_TIME_BASE, None)
    }
}

/// 超出範圍的聲音會被截掉
fn to_i16(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16
}

const AUDIO_TIME_BASE: Rational = Rational(1, SAMPLE_RATE as i32);

fn to_samples(seconds: f64) -> i64 {
    (seconds * f64::from(SAMPLE_RATE)).round() as i64
}

fn open_audio_encoder(
    codec: AudioCodec,
    flags: codec::Flags,
) -> Result<codec::encoder::audio::Encoder, ffmpeg::Error> {
    const F32: Sample = Sample::F32(sample::Type::Planar);
    const I16: Sample = Sample::I16(sample::Type::Packed);
    let (name, format, bit_rate) = match codec {
        AudioCodec::Aac => ("aac", F32, Some(AUDIO_BIT_RATE)),
        AudioCodec::Mp3 => ("libmp3lame", F32, Some(AUDIO_BIT_RATE)),
        AudioCodec::Wav => ("pcm_s16le", I16, None),
        AudioCodec::Flac => ("flac", I16, None),
    };
    let codec = codec::encoder::find_by_name(name).ok_or(ffmpeg::Error::EncoderNotFound)?;
    let mut context = codec::context::Context::new_with_codec(codec);
    context.set_flags(flags);
    let mut encoder = context.encoder().audio()?;
    encoder.set_rate(SAMPLE_RATE as i32);
    encoder.set_channel_layout(ChannelLayout::STEREO);
    encoder.set_format(format);
    encoder.set_time_base(AUDIO_TIME_BASE);
    if let Some(bit_rate) = bit_rate {
        encoder.set_bit_rate(bit_rate);
    }
    encoder.open_as(codec)
}

/// 交錯的雙聲道 f32 → 編碼器需要的格式：分開的 f32 或交錯的 i16
fn audio_frame(samples: &[f32], format: Sample) -> frame::Audio {
    let mut frame = frame::Audio::new(format, samples.len() / CHANNELS, ChannelLayout::STEREO);
    frame.set_rate(SAMPLE_RATE);
    if frame.is_packed() {
        for (out, pair) in frame.plane_mut::<(i16, i16)>(0).iter_mut().zip(samples.chunks_exact(CHANNELS)) {
            *out = (to_i16(pair[0]), to_i16(pair[1]));
        }
        return frame;
    }
    for channel in 0..CHANNELS {
        let plane = frame.plane_mut::<f32>(channel);
        for (out, pair) in plane.iter_mut().zip(samples.chunks_exact(CHANNELS)) {
            *out = pair[channel];
        }
    }
    frame
}
