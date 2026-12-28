//! 用 swscale 縮放畫面並轉換色彩，把來源的色彩空間和範圍一起帶進去。

use ffmpeg_next as ffmpeg;
use ffmpeg::format::Pixel;
use ffmpeg::{color, ffi, frame};

/// 色彩處理用的格式：16-bit、含透明度的 RGB，四個平面依序是 G、B、R、A。
pub const DEEP_RGB: Pixel = Pixel::GBRAP16LE;
/// 同 `DEEP_RGB`，但是四個數值放在一起，給顯示卡使用
const DEEP_RGBA: Pixel = Pixel::RGBA64LE;

/// 可以重複使用的縮放器，來源或輸出的規格改變時才重新建立。
#[derive(Default)]
pub struct Scaler {
    context: Option<(Conversion, Context)>,
}

#[derive(Clone, Copy, PartialEq)]
struct Conversion {
    from: Side,
    to: Side,
}

/// 轉換的一邊。matrix 是 FFmpeg 的色彩空間編號，RGB 用不到。
#[derive(Clone, Copy, PartialEq)]
struct Side {
    format: Pixel,
    width: u32,
    height: u32,
    matrix: i32,
    full_range: bool,
}

impl Scaler {
    /// 影片的一幀 → `DEEP_RGB`。
    pub fn to_deep_rgb(&mut self, source: &frame::Video, width: u32, height: u32) -> Result<frame::Video, String> {
        self.to_deep(source, DEEP_RGB, width, height)
    }

    /// 影片的一幀 → `DEEP_RGBA`，尺寸不變。
    pub fn to_deep_rgba(&mut self, source: &frame::Video) -> Result<frame::Video, String> {
        // swscale 把 4:2:0 直接轉成 RGBA64 時，鮮豔的顏色會溢位，所以先轉成分開的平面
        let planar = self.to_deep_rgb(source, source.width(), source.height())?;
        let mut out = frame::Video::new(DEEP_RGBA, source.width(), source.height());
        let row_bytes = source.width() as usize * 8;
        let stride = out.stride(0);
        let planes = [2, 0, 1, 3].map(|plane| (planar.data(plane), planar.stride(plane)));
        for (y, row) in out.data_mut(0).chunks_mut(stride).take(source.height() as usize).enumerate() {
            let rows = planes.map(|(data, stride)| data[y * stride..].as_chunks::<2>().0);
            for (x, pixel) in row[..row_bytes].as_chunks_mut::<8>().0.iter_mut().enumerate() {
                for (channel, plane) in pixel.as_chunks_mut::<2>().0.iter_mut().zip(rows) {
                    *channel = plane[x];
                }
            }
        }
        Ok(out)
    }

    fn to_deep(&mut self, source: &frame::Video, to: Pixel, width: u32, height: u32) -> Result<frame::Video, String> {
        let to = Side { format: to, width, height, matrix: ffi::SWS_CS_ITU709, full_range: true };
        let mut out = self.run(source, Conversion { from: source_side(source), to })?;
        out.set_color_space(color::Space::RGB);
        out.set_color_range(color::Range::JPEG);
        Ok(out)
    }

    /// 影片的一幀 → 縮放後直接給編碼器，不經過 8-bit。YUV 是 BT.709、有限範圍。
    pub fn to_encoded(
        &mut self,
        source: &frame::Video,
        format: Pixel,
        width: u32,
        height: u32,
    ) -> Result<frame::Video, String> {
        if is_rgb(format) {
            return self.to_deep(source, format, width, height);
        }
        let to = Side { format, width, height, matrix: ffi::SWS_CS_ITU709, full_range: false };
        let mut out = self.run(source, Conversion { from: source_side(source), to })?;
        tag_as_video(&mut out);
        Ok(out)
    }

    /// 只改變 8-bit RGB 的排列方式，數值和尺寸不變。
    pub fn to_rgb(&mut self, source: &frame::Video, format: Pixel) -> Result<frame::Video, String> {
        let (width, height) = (source.width(), source.height());
        let side = |format| Side { format, width, height, matrix: ffi::SWS_CS_ITU709, full_range: true };
        self.run(source, Conversion { from: side(source.format()), to: side(format) })
    }

    /// 8-bit RGB → 影片編碼用的 BT.709、有限範圍的 YUV，尺寸不變。
    pub fn to_video(&mut self, source: &frame::Video, format: Pixel) -> Result<frame::Video, String> {
        let (width, height) = (source.width(), source.height());
        let side = |format, full_range| Side { format, width, height, matrix: ffi::SWS_CS_ITU709, full_range };
        let mut out = self.run(source, Conversion { from: side(source.format(), true), to: side(format, false) })?;
        tag_as_video(&mut out);
        Ok(out)
    }

    fn run(&mut self, source: &frame::Video, conversion: Conversion) -> Result<frame::Video, String> {
        if self.context.as_ref().is_none_or(|(c, _)| *c != conversion) {
            self.context = Some((conversion, Context::new(conversion)?));
        }
        let (_, context) = self.context.as_mut().unwrap();
        let to = conversion.to;
        let mut out = frame::Video::new(to.format, to.width, to.height);
        // SAFETY: context 已經初始化，source 和 out 的格式和尺寸都和建立時相同。
        let result = unsafe { ffi::sws_scale_frame(context.0, out.as_mut_ptr(), source.as_ptr()) };
        if result < 0 {
            return Err(format!("縮放失敗（{}）", ffmpeg::Error::from(result)));
        }
        Ok(out)
    }
}

fn source_side(source: &frame::Video) -> Side {
    let format = source.format();
    // RGB 沒有色彩空間和範圍的問題。兩邊要一樣，swscale 才不會改變顏色
    let rgb = is_rgb(format);
    Side {
        format,
        width: source.width(),
        height: source.height(),
        matrix: if rgb { ffi::SWS_CS_ITU709 } else { source_matrix(source) },
        full_range: rgb || is_full_range(source),
    }
}

/// 標示成 BT.709、有限範圍
fn tag_as_video(frame: &mut frame::Video) {
    frame.set_color_space(color::Space::BT709);
    frame.set_color_range(color::Range::MPEG);
    frame.set_color_primaries(color::Primaries::BT709);
    frame.set_color_transfer_characteristic(color::TransferCharacteristic::BT709);
}

/// 來源的 YUV 色彩空間。沒有標示時，HD 以上當作 BT.709，較小的當作 BT.601。
fn source_matrix(source: &frame::Video) -> i32 {
    // SAFETY: source 是有效的 AVFrame。
    let tagged = unsafe { (*source.as_ptr()).colorspace } as i32;
    let (long, short) = (source.width().max(source.height()), source.width().min(source.height()));
    match tagged {
        // 對應 AVColorSpace：BT.709、FCC、BT.470BG、SMPTE 170M、SMPTE 240M、BT.2020
        1 | 4 | 5 | 6 | 7 | 9 | 10 => tagged,
        // 直式影片也一樣，所以比較的是長邊和短邊
        _ if long >= 1280 || short >= 720 => ffi::SWS_CS_ITU709,
        _ => ffi::SWS_CS_ITU601,
    }
}

/// 亮度裡紅色和藍色的比例，由色彩空間決定
pub fn luma_weights(source: &frame::Video) -> (f32, f32) {
    match source_matrix(source) {
        ffi::SWS_CS_ITU709 => (0.2126, 0.0722),
        4 => (0.30, 0.11),
        7 => (0.212, 0.087),
        9 | 10 => (0.2627, 0.0593),
        _ => (0.299, 0.114),
    }
}

/// 色度的取樣位置離四個亮度像素的中心多遠，以亮度的像素為單位。取樣時要往反方向移動。
pub fn chroma_offset(source: &frame::Video) -> (f32, f32) {
    // SAFETY: source 是有效的 AVFrame。
    let location = unsafe { (*source.as_ptr()).chroma_location } as i32;
    match location {
        // AVCHROMA_LOC_CENTER
        2 => (0.0, 0.0),
        // AVCHROMA_LOC_TOPLEFT
        3 => (0.5, 0.5),
        // 沒有標示時和 H.264、HEVC 的預設相同：靠左
        _ => (0.5, 0.0),
    }
}

/// 數值是 0~255，不是 16~235。沒有標示時當作 16~235
pub fn is_full_range(source: &frame::Video) -> bool {
    source.color_range() == color::Range::JPEG || is_full_range_format(source.format())
}

pub fn has_alpha(format: Pixel) -> bool {
    const ALPHA: u64 = (ffi::AV_PIX_FMT_FLAG_ALPHA | ffi::AV_PIX_FMT_FLAG_PAL) as u64;
    // SAFETY: 回傳的是 FFmpeg 裡的常數，或是 null。
    unsafe { ffi::av_pix_fmt_desc_get(format.into()).as_ref() }.is_some_and(|d| d.flags & ALPHA != 0)
}

/// 內容是 RGB，不是 YUV。包括使用調色盤的格式。
pub fn is_rgb(format: Pixel) -> bool {
    const RGB: u64 = (ffi::AV_PIX_FMT_FLAG_RGB | ffi::AV_PIX_FMT_FLAG_PAL) as u64;
    // SAFETY: 回傳的是 FFmpeg 裡的常數，或是 null。
    unsafe { ffi::av_pix_fmt_desc_get(format.into()).as_ref() }.is_some_and(|d| d.flags & RGB != 0)
}

/// 舊的 JPEG 專用格式，本身就代表完整範圍
fn is_full_range_format(format: Pixel) -> bool {
    matches!(format, Pixel::YUVJ420P | Pixel::YUVJ422P | Pixel::YUVJ444P | Pixel::YUVJ440P | Pixel::YUVJ411P)
}

struct Context(*mut ffi::SwsContext);

// SAFETY: 縮放器可以換執行緒使用，只是不能同時被兩個執行緒使用；Scaler 一次只有一個擁有者。
unsafe impl Send for Context {}

impl Context {
    fn new(Conversion { from, to }: Conversion) -> Result<Self, String> {
        // SAFETY: 欄位都在初始化之前設定；失敗時由 Drop 釋放。
        unsafe {
            let context = Self(ffi::sws_alloc_context());
            let sws = context.0.as_mut().ok_or("無法建立縮放器（記憶體不足）")?;
            sws.flags = (ffi::SwsFlags::SWS_BILINEAR as u32)
                | (ffi::SwsFlags::SWS_ACCURATE_RND as u32)
                | (ffi::SwsFlags::SWS_FULL_CHR_H_INT as u32);
            // 0 = 依 CPU 核心數自動決定
            sws.threads = 0;
            sws.src_w = from.width as i32;
            sws.src_h = from.height as i32;
            sws.src_format = ffi::AVPixelFormat::from(from.format) as i32;
            sws.dst_w = to.width as i32;
            sws.dst_h = to.height as i32;
            sws.dst_format = ffi::AVPixelFormat::from(to.format) as i32;
            let result = ffi::sws_init_context(context.0, std::ptr::null_mut(), std::ptr::null_mut());
            if result < 0 {
                return Err(format!("無法建立縮放器（{}）", ffmpeg::Error::from(result)));
            }
            const ONE: i32 = 1 << 16;
            ffi::sws_setColorspaceDetails(
                context.0,
                ffi::sws_getCoefficients(from.matrix),
                i32::from(from.full_range),
                ffi::sws_getCoefficients(to.matrix),
                i32::from(to.full_range),
                0,
                ONE,
                ONE,
            );
            Ok(context)
        }
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        // SAFETY: 指標來自 sws_alloc_context（或是 null），只釋放一次。
        unsafe { ffi::sws_free_context(&mut self.0) };
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::fixture;
    use crate::video::VideoSource;

    #[test]
    fn saturated_colors_are_right_for_every_format() {
        let mut video = VideoSource::open_with(&fixture("bars_1080p_hevc10.mp4"), None).unwrap();
        let frame = &video.frame_at(0.0).unwrap().frame;
        for format in [
            Pixel::YUV420P,
            Pixel::YUV420P10LE,
            Pixel::YUV420P12LE,
            Pixel::NV12,
            Pixel::P010LE,
            Pixel::YUVA420P,
            Pixel::YUV422P10LE,
            Pixel::YUV444P10LE,
        ] {
            let source = Scaler::default().to_encoded(frame, format, 1920, 1080).unwrap();
            let rgba = Scaler::default().to_deep_rgba(&source).unwrap();
            let at = rgba.stride(0) * 200 + 700 * 8;
            let color: Vec<u8> = rgba.data(0)[at..at + 8].chunks(2).map(|c| c[1]).collect();
            // 青色的那一條
            let close = color.iter().zip([16_u8, 210, 189, 255]).all(|(a, e)| a.abs_diff(e) <= 2);
            assert!(close, "{format:?}：{color:?}");
        }
    }
}
