//! 用 swscale 縮放畫面並轉換色彩，把來源的色彩空間和範圍一起帶進去。

use ffmpeg_next as ffmpeg;
use ffmpeg::format::Pixel;
use ffmpeg::{color, ffi, frame};

/// 色彩處理用的格式：16-bit、含透明度的 RGB，四個平面依序是 G、B、R、A。
pub const DEEP_RGB: Pixel = Pixel::GBRAP16LE;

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
        let to = Side { format: DEEP_RGB, width, height, matrix: ffi::SWS_CS_ITU709, full_range: true };
        let (format, width, height) = (source.format(), source.width(), source.height());
        // RGB 沒有色彩空間和範圍的問題。兩邊要一樣，swscale 才不會改變顏色
        let rgb = is_rgb(format);
        let from = Side {
            format,
            width,
            height,
            matrix: if rgb { to.matrix } else { source_matrix(source) },
            full_range: rgb || source.color_range() == color::Range::JPEG || is_full_range_format(format),
        };
        let mut out = self.run(source, Conversion { from, to })?;
        out.set_color_space(color::Space::RGB);
        out.set_color_range(color::Range::JPEG);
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
        out.set_color_space(color::Space::BT709);
        out.set_color_range(color::Range::MPEG);
        out.set_color_primaries(color::Primaries::BT709);
        out.set_color_transfer_characteristic(color::TransferCharacteristic::BT709);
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
