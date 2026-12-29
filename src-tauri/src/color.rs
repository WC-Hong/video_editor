//! 片段的色彩調整。實際的計算在 gpu/shaders.hlsl。

use crate::image::RgbaImage;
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

/// 換算成 shader 對每個像素要做的計算，依序是：曝光、對比度、色溫和色調、飽和度。
pub struct Grade {
    pub exposure: f32,
    pub contrast: f32,
    /// 色溫和色調合在一起的倍率
    pub balance: [f32; 3],
    pub saturation: f32,
}

impl Grade {
    pub fn new(adjustment: Option<&Adjustment>) -> Self {
        let Some(adjustment) = adjustment else {
            return Self { exposure: 1.0, contrast: 1.0, balance: [1.0; 3], saturation: 1.0 };
        };
        let Adjustment { lut: _, temperature, tint, saturation, exposure, contrast } = *adjustment;
        let [temperature, tint, saturation, exposure, contrast] =
            [temperature, tint, saturation, exposure, contrast].map(|v| (v / SLIDER_MAX).clamp(-1.0, 1.0));
        Self {
            // 光線乘上 2^檔數，換算成畫面數值的倍率
            exposure: (exposure * EXPOSURE_STOPS / DISPLAY_GAMMA).exp2(),
            contrast: contrast.exp2(),
            balance: [0, 1, 2].map(|i| (temperature * TEMPERATURE_GAIN[i] + tint * TINT_GAIN[i]).exp2()),
            saturation: 1.0 + saturation,
        }
    }
}

/// 小於這個像素數時不分執行緒，建立執行緒的時間反而比較長
const PARALLEL_PIXELS: usize = 128 * 128;
const MAX_THREADS: usize = 8;

/// 16-bit 的最大值
const DEEP_MAX: f32 = 65535.0;

/// `DEEP_RGB` → 8-bit RGBA，透明的部分疊在黑色上。給縮圖使用。
pub fn to_rgba(source: &frame::Video) -> RgbaImage {
    let mut image = RgbaImage::black(source.width(), source.height());
    for_each_row(&mut image, |y, out| {
        let [g, b, r, a] = [0, 1, 2, 3].map(|plane| row(source, plane, y));
        for (x, pixel) in out.chunks_exact_mut(4).enumerate() {
            let scale = f32::from(a[x]) / DEEP_MAX / DEEP_MAX * 255.0;
            for (out, value) in pixel.iter_mut().zip([r[x], g[x], b[x]]) {
                *out = (f32::from(value) * scale + 0.5) as u8;
            }
        }
    });
    image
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
