//! 簡單的 RGBA 畫面。

use ffmpeg_next::format::Pixel;
use ffmpeg_next::frame;

/// 一張 RGBA 畫面，每個像素 4 bytes，一列緊接著一列。
#[derive(Clone)]
pub struct RgbaImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbaImage {
    pub fn black(width: u32, height: u32) -> Self {
        let mut data = vec![0; width as usize * height as usize * 4];
        for alpha in data.iter_mut().skip(3).step_by(4) {
            *alpha = 255;
        }
        Self { width, height, data }
    }

    pub fn transparent(width: u32, height: u32) -> Self {
        Self { width, height, data: vec![0; width as usize * height as usize * 4] }
    }

    #[cfg(test)]
    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let i = (y as usize * self.width as usize + x as usize) * 4;
        self.data[i..i + 4].try_into().unwrap()
    }

    /// 複製成 FFmpeg 的畫面，每列可能有 padding。
    pub fn to_frame(&self) -> frame::Video {
        self.to_padded_frame(1)
    }

    /// 同 `to_frame`，並重複最右邊和最下面的像素，讓寬高補到 `multiple` 的倍數。
    pub fn to_padded_frame(&self, multiple: u32) -> frame::Video {
        let (width, height) = (self.width.next_multiple_of(multiple), self.height.next_multiple_of(multiple));
        let mut frame = frame::Video::new(Pixel::RGBA, width, height);
        let stride = frame.stride(0);
        let row_bytes = self.width as usize * 4;
        for (y, dst) in frame.data_mut(0).chunks_mut(stride).take(height as usize).enumerate() {
            let row = y.min(self.height as usize - 1) * row_bytes;
            let src = &self.data[row..row + row_bytes];
            dst[..row_bytes].copy_from_slice(src);
            for pixel in dst[row_bytes..width as usize * 4].chunks_exact_mut(4) {
                pixel.copy_from_slice(&src[row_bytes - 4..]);
            }
        }
        frame
    }

    /// 把 `src` 貼到 (x, y)，超出範圍的部分會被裁掉。
    pub fn blit(&mut self, src: &RgbaImage, x: u32, y: u32) {
        let w = src.width.min(self.width.saturating_sub(x)) as usize * 4;
        for row in 0..src.height.min(self.height.saturating_sub(y)) {
            let s = row as usize * src.width as usize * 4;
            let d = ((y + row) as usize * self.width as usize + x as usize) * 4;
            self.data[d..d + w].copy_from_slice(&src.data[s..s + w]);
        }
    }
}
