//! 高位元深度的色彩處理，最後才轉成 8-bit。

use crate::compose::Background;
use crate::image::RgbaImage;
use crate::scale::DEEP_RGB;
use ffmpeg_next::frame;

/// 小於這個像素數時不分執行緒，建立執行緒的時間反而比較長
const PARALLEL_PIXELS: usize = 128 * 128;
const MAX_THREADS: usize = 8;

/// 16-bit 的最大值
const DEEP_MAX: f32 = 65535.0;

/// 把 `DEEP_RGB` 的畫面轉成 8-bit RGBA。背景是黑色時，透明的部分疊在黑色上。
pub fn to_rgba8(source: &frame::Video, background: Background) -> RgbaImage {
    let (width, height) = (source.width(), source.height());
    let mut image = RgbaImage::transparent(width, height);
    for_each_row(&mut image, |y, out| {
        let [g, b, r, a] = [0, 1, 2, 3].map(|plane| row(source, plane, y));
        for (x, pixel) in out.chunks_exact_mut(4).enumerate() {
            let alpha = f32::from(a[x]) / DEEP_MAX;
            let (scale, alpha) = match background {
                Background::Black => (alpha, 1.0),
                Background::Transparent => (1.0, alpha),
            };
            let rgb = [r[x], g[x], b[x]].map(|v| f32::from(v) / DEEP_MAX);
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
