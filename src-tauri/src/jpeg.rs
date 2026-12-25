//! 用 FFmpeg 的 mjpeg 編碼器把 RGBA 畫面壓成 JPEG，傳給前端顯示。

use crate::image::RgbaImage;
use ffmpeg_next as ffmpeg;
use ffmpeg::format::Pixel;
use ffmpeg::software::scaling;
use ffmpeg::{codec, frame, Rational};

/// qscale 2–31，越小品質越好、檔案越大。
const QUALITY: i32 = 4;

/// 可以重複使用的 JPEG 編碼器（同一個尺寸只建立一次編碼器和色彩轉換器）。
#[derive(Default)]
pub struct JpegEncoder {
    state: Option<EncoderState>,
}

struct EncoderState {
    width: u32,
    height: u32,
    scaler: scaling::Context,
    encoder: codec::encoder::Video,
    next_pts: i64,
}

// SAFETY: 編碼器和縮放器只會在持有它的那個執行緒（透過 Mutex）上使用。
unsafe impl Send for EncoderState {}

impl JpegEncoder {
    pub fn encode(&mut self, image: &RgbaImage) -> Result<Vec<u8>, String> {
        if self
            .state
            .as_ref()
            .is_none_or(|s| (s.width, s.height) != (image.width, image.height))
        {
            self.state = Some(EncoderState::new(image.width, image.height)?);
        }
        self.state.as_mut().unwrap().encode(image)
    }
}

impl EncoderState {
    fn new(width: u32, height: u32) -> Result<Self, String> {
        let codec = codec::encoder::find(codec::Id::MJPEG).ok_or("找不到 mjpeg 編碼器")?;
        let mut encoder = codec::context::Context::new_with_codec(codec)
            .encoder()
            .video()
            .map_err(|e| format!("無法建立 JPEG 編碼器（{e}）"))?;
        encoder.set_width(width);
        encoder.set_height(height);
        encoder.set_format(Pixel::YUVJ420P);
        encoder.set_time_base(Rational::new(1, 30));
        encoder.set_flags(codec::Flags::QSCALE);
        encoder.set_global_quality(QUALITY * ffmpeg::ffi::FF_QP2LAMBDA);
        let encoder = encoder
            .open_as(codec)
            .map_err(|e| format!("無法開啟 JPEG 編碼器（{e}）"))?;
        let scaler = scaling::Context::get(
            Pixel::RGBA,
            width,
            height,
            Pixel::YUVJ420P,
            width,
            height,
            scaling::Flags::BILINEAR,
        )
        .map_err(|e| format!("無法建立色彩轉換器（{e}）"))?;
        Ok(Self { width, height, scaler, encoder, next_pts: 0 })
    }

    fn encode(&mut self, image: &RgbaImage) -> Result<Vec<u8>, String> {
        let mut rgba = frame::Video::new(Pixel::RGBA, image.width, image.height);
        let stride = rgba.stride(0);
        let row_bytes = image.width as usize * 4;
        let dst = rgba.data_mut(0);
        for row in 0..image.height as usize {
            dst[row * stride..row * stride + row_bytes]
                .copy_from_slice(&image.data[row * row_bytes..(row + 1) * row_bytes]);
        }

        let mut yuv = frame::Video::empty();
        self.scaler.run(&rgba, &mut yuv).map_err(|e| format!("色彩轉換失敗（{e}）"))?;
        yuv.set_quality((QUALITY * ffmpeg::ffi::FF_QP2LAMBDA) as usize);
        // 編碼器要求 pts 遞增
        self.next_pts += 1;
        yuv.set_pts(Some(self.next_pts));

        self.encoder.send_frame(&yuv).map_err(|e| format!("JPEG 編碼失敗（{e}）"))?;
        let mut packet = ffmpeg::Packet::empty();
        self.encoder
            .receive_packet(&mut packet)
            .map_err(|e| format!("JPEG 編碼失敗（{e}）"))?;
        Ok(packet.data().unwrap_or_default().to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_a_jpeg() {
        crate::media::init_ffmpeg().unwrap();
        let mut encoder = JpegEncoder::default();
        for _ in 0..2 {
            let bytes = encoder.encode(&RgbaImage::black(64, 36)).unwrap();
            assert_eq!(&bytes[..2], &[0xFF, 0xD8], "JPEG 開頭應該是 SOI");
        }
    }
}
