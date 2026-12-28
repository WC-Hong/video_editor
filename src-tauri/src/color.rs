//! 高位元深度的色彩處理，最後才轉成 8-bit。

use crate::compose::Background;
use crate::image::RgbaImage;
use crate::lut::LutCache;
use crate::scale::DEEP_RGB;
use ffmpeg_next::frame;
use serde::Deserialize;

/// 要套用的 LUT
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Lut {
    pub path: String,
    /// 0～100，0 是原圖、100 是完全套用
    pub strength: f32,
}

/// 一個片段的色彩調整。LUT 以外的每一項都是 -50～50，0 代表不調整。
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Adjustment {
    /// 在其他調整之前套用；沒有套用時是 None
    pub lut: Option<Lut>,
    /// 藍 → 黃
    pub temperature: f32,
    /// 綠 → 洋紅
    pub tint: f32,
    /// 黑白 → 兩倍
    pub saturation: f32,
    /// 暗 2 檔 → 亮 2 檔
    pub exposure: f32,
    /// 一半 → 兩倍
    pub contrast: f32,
}

/// 拉桿兩端的數值
const SLIDER_MAX: f32 = 50.0;
/// 曝光拉到底時改變幾檔（光線變成幾次 2 倍）
const EXPOSURE_STOPS: f32 = 2.0;
/// 畫面數值和光線的關係（近似）：光線 = 數值 ^ DISPLAY_GAMMA
const DISPLAY_GAMMA: f32 = 2.2;
/// 色溫和色調拉到 +50 時，紅、綠、藍各變成 2 的幾次方倍；-50 時相反
const TEMPERATURE_GAIN: [f32; 3] = [0.25, 0.1, -0.45];
const TINT_GAIN: [f32; 3] = [0.15, -0.3, 0.15];
/// BT.709 的亮度比例
const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

/// 換算成每個像素要做的計算，依序是：曝光、對比度、色溫和色調、飽和度。
struct Grade {
    exposure: f32,
    contrast: f32,
    /// 色溫和色調合在一起的倍率
    balance: [f32; 3],
    saturation: f32,
}

impl Grade {
    /// 全部是 0 時是 None，畫面和沒有調整完全相同。
    fn new(adjustment: &Adjustment) -> Option<Self> {
        let Adjustment { lut: _, temperature, tint, saturation, exposure, contrast } = *adjustment;
        if [temperature, tint, saturation, exposure, contrast] == [0.0; 5] {
            return None;
        }
        let [temperature, tint, saturation, exposure, contrast] =
            [temperature, tint, saturation, exposure, contrast].map(|v| (v / SLIDER_MAX).clamp(-1.0, 1.0));
        Some(Self {
            // 光線乘上 2^檔數，換算成畫面數值的倍率
            exposure: (exposure * EXPOSURE_STOPS / DISPLAY_GAMMA).exp2(),
            contrast: contrast.exp2(),
            balance: [0, 1, 2].map(|i| (temperature * TEMPERATURE_GAIN[i] + tint * TINT_GAIN[i]).exp2()),
            saturation: 1.0 + saturation,
        })
    }

    /// 0~1 的 RGB。中間的結果可以超出範圍，最後轉成 8-bit 時才限制。
    #[inline(always)]
    fn apply(&self, rgb: [f32; 3]) -> [f32; 3] {
        let mut out = [0.0; 3];
        for i in 0..3 {
            out[i] = ((rgb[i] * self.exposure - 0.5) * self.contrast + 0.5) * self.balance[i];
        }
        let luma = out[0] * LUMA[0] + out[1] * LUMA[1] + out[2] * LUMA[2];
        out.map(|v| luma + (v - luma) * self.saturation)
    }
}

/// 小於這個像素數時不分執行緒，建立執行緒的時間反而比較長
const PARALLEL_PIXELS: usize = 128 * 128;
const MAX_THREADS: usize = 8;

/// 16-bit 的最大值
const DEEP_MAX: f32 = 65535.0;

/// 套用色彩調整，再把 `DEEP_RGB` 的畫面轉成 8-bit RGBA。背景是黑色時，透明的部分疊在黑色上。
/// LUT 遺失或損壞時略過它，其他調整照常。
pub fn render(
    source: &frame::Video,
    adjustment: Option<&Adjustment>,
    luts: &mut LutCache,
    background: Background,
) -> RgbaImage {
    let lut = adjustment.and_then(|a| a.lut.as_ref()).filter(|lut| lut.strength > 0.0);
    let applied = lut.and_then(|lut| match luts.apply(&lut.path, source) {
        Ok(frame) => Some((frame, (lut.strength / 100.0).min(1.0))),
        Err(message) => {
            eprintln!("{message}");
            None
        }
    });
    let grade = adjustment.and_then(Grade::new);
    match (&applied, &grade) {
        (None, None) => convert(source, None, background, |rgb| rgb),
        (None, Some(grade)) => convert(source, None, background, |rgb| grade.apply(rgb)),
        (Some((lut, strength)), None) => convert(source, Some((lut, *strength)), background, |rgb| rgb),
        (Some((lut, strength)), Some(grade)) => {
            convert(source, Some((lut, *strength)), background, |rgb| grade.apply(rgb))
        }
    }
}

/// 轉成 8-bit RGBA。`lut` 是套用 LUT 後的畫面和強度（0~1），依強度和原圖混合後才做其他調整。
fn convert(
    source: &frame::Video,
    lut: Option<(&frame::Video, f32)>,
    background: Background,
    adjust: impl Fn([f32; 3]) -> [f32; 3] + Sync,
) -> RgbaImage {
    let (width, height) = (source.width(), source.height());
    let mut image = RgbaImage::transparent(width, height);
    for_each_row(&mut image, |y, out| {
        let [g, b, r, a] = [0, 1, 2, 3].map(|plane| row(source, plane, y));
        let lut = lut.map(|(frame, strength)| ([2, 0, 1].map(|plane| row(frame, plane, y)), strength));
        for (x, pixel) in out.chunks_exact_mut(4).enumerate() {
            let alpha = f32::from(a[x]) / DEEP_MAX;
            let (scale, alpha) = match background {
                Background::Black => (alpha, 1.0),
                Background::Transparent => (1.0, alpha),
            };
            let mut rgb = [r[x], g[x], b[x]].map(|v| f32::from(v) / DEEP_MAX);
            if let Some((mapped, strength)) = &lut {
                for i in 0..3 {
                    rgb[i] += (f32::from(mapped[i][x]) / DEEP_MAX - rgb[i]) * strength;
                }
            }
            let rgb = adjust(rgb);
            // 先限制範圍再疊在黑色上，過亮的半透明像素才不會變得比較不透明
            let rgb = rgb.map(|v| v.clamp(0.0, 1.0));
            pixel[0] = to_u8(rgb[0] * scale);
            pixel[1] = to_u8(rgb[1] * scale);
            pixel[2] = to_u8(rgb[2] * scale);
            pixel[3] = to_u8(alpha);
        }
    });
    image
}

/// 0~1 → 0~255，四捨五入，超出範圍的會被限制
fn to_u8(value: f32) -> u8 {
    (value * 255.0 + 0.5) as u8
}

/// 對每一列呼叫 `f(y, 那一列的 bytes)`，畫面夠大時分給多個執行緒。
fn for_each_row(image: &mut RgbaImage, f: impl Fn(usize, &mut [u8]) + Sync) {
    let (width, height) = (image.width as usize, image.height as usize);
    let threads = if width * height < PARALLEL_PIXELS {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |n| n.get()).min(MAX_THREADS)
    };
    let rows = height.div_ceil(threads).max(1);
    let run = |first: usize, bytes: &mut [u8]| {
        for (i, out) in bytes.chunks_exact_mut(width * 4).enumerate() {
            f(first + i, out);
        }
    };
    std::thread::scope(|scope| {
        let mut parts = image.data.chunks_mut(rows * width * 4).enumerate();
        // 第一份留給目前的執行緒
        let first = parts.next();
        for (i, part) in parts {
            let run = &run;
            scope.spawn(move || run(i * rows, part));
        }
        if let Some((_, part)) = first {
            run(0, part);
        }
    });
}

/// `DEEP_RGB` 畫面的一個平面裡的一列
fn row(frame: &frame::Video, plane: usize, y: usize) -> &[u16] {
    assert_eq!(frame.format(), DEEP_RGB);
    let stride = frame.stride(plane);
    let bytes = &frame.data(plane)[y * stride..][..frame.width() as usize * 2];
    // SAFETY: 任何 bytes 都是有效的 u16；沒有對齊時 align_to 會讓前後有剩餘，下面會檢查。
    let (before, values, after) = unsafe { bytes.align_to::<u16>() };
    assert!(before.is_empty() && after.is_empty(), "FFmpeg 的畫面應該有對齊");
    values
}
