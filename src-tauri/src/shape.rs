//! 片段在畫面上的位置和形狀：裁切、鏡像、旋轉、縮放、位置和遮罩。
//! 位置和遮罩的數值以 1920×1080 的畫面為準，X 往右為正、Y 往下為正。

use serde::Deserialize;

const FRAME_WIDTH: f32 = 1920.0;
const FRAME_HEIGHT: f32 = 1080.0;

/// 裁切後保留的矩形，以素材的寬高為 1
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Crop {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Default for Crop {
    fn default() -> Self {
        Self { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }
    }
}

/// 鏡像、旋轉、縮放和位置。先鏡像再旋轉。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform {
    /// 片段中心相對畫面中心的位移
    pub x: f32,
    pub y: f32,
    /// 相對於「完整的素材等比例放進畫面」的倍率
    pub scale: f32,
    pub mirror_x: bool,
    pub mirror_y: bool,
    /// 順時針 0、90、180 或 270 度
    pub rotation: u32,
}

impl Default for Transform {
    fn default() -> Self {
        Self { x: 0.0, y: 0.0, scale: 1.0, mirror_x: false, mirror_y: false, rotation: 0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskShape {
    Circle,
    Rectangle,
    Star,
    Heart,
}

/// 只顯示片段在形狀裡面的部分。以片段本身的方向和縮放 100% 為準，(0, 0) 是裁切後畫面的中心。
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Mask {
    pub shape: MaskShape,
    pub x: f32,
    pub y: f32,
    /// 順時針幾度
    pub rotation: f32,
    pub width: f32,
    pub height: f32,
    /// 邊緣模糊和圓角：0～100，100 是短邊的一半
    pub feather: f32,
    pub roundness: f32,
}

/// 片段要畫在輸出畫面的哪裡
#[derive(Debug, Clone, Copy)]
pub struct Placement {
    /// 左、上、右、下（像素），已經對齊整數
    pub rect: [f32; 4],
    /// 左上、右上、左下、右下，在裁切後的畫面裡的位置（0~1）
    pub corners: [[f32; 2]; 4],
    /// 縮放 100% 時，裁切後的畫面大小
    pub clip_size: [f32; 2],
    /// 轉了 90 或 270 度，寬高對調
    sideways: bool,
}

impl Placement {
    pub fn new(source: (u32, u32), crop: &Crop, transform: &Transform, output: (u32, u32)) -> Self {
        let (source_w, source_h) = (source.0.max(1) as f32, source.1.max(1) as f32);
        let fit = (FRAME_WIDTH / source_w).min(FRAME_HEIGHT / source_h);
        let clip_size = [source_w * crop.width * fit, source_h * crop.height * fit];
        let sideways = transform.rotation % 180 == 90;
        let [mut width, mut height] = clip_size.map(|v| v * transform.scale);
        if sideways {
            (width, height) = (height, width);
        }
        let to_output = |center: f32, size: f32, frame: f32, output: u32| {
            let scale = output as f32 / frame;
            let start = ((center - size / 2.0 + frame / 2.0) * scale).round();
            let end = ((center + size / 2.0 + frame / 2.0) * scale).round();
            // 再小也至少有一個像素
            (start, end.max(start + 1.0))
        };
        let (left, right) = to_output(transform.x, width, FRAME_WIDTH, output.0);
        let (top, bottom) = to_output(transform.y, height, FRAME_HEIGHT, output.1);
        let corners = [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [1.0, 1.0]].map(|[x, y]: [f32; 2]| {
            // 從輸出的位置往回推：先轉回來，再鏡像
            let [x, y] = match transform.rotation {
                90 => [y, 1.0 - x],
                180 => [1.0 - x, 1.0 - y],
                270 => [1.0 - y, x],
                _ => [x, y],
            };
            [if transform.mirror_x { 1.0 - x } else { x }, if transform.mirror_y { 1.0 - y } else { y }]
        });
        Self { rect: [left, top, right, bottom], corners, clip_size, sideways }
    }

    /// 素材的寬和高，在輸出的畫面上各有幾個像素
    pub fn source_axes(&self) -> (f32, f32) {
        let [left, top, right, bottom] = self.rect;
        if self.sideways { (bottom - top, right - left) } else { (right - left, bottom - top) }
    }

    pub fn covers(&self, (width, height): (u32, u32)) -> bool {
        let [left, top, right, bottom] = self.rect;
        left <= 0.0 && top <= 0.0 && right >= width as f32 && bottom >= height as f32
    }

    /// 完全在畫面外面
    pub fn is_outside(&self, (width, height): (u32, u32)) -> bool {
        let [left, top, right, bottom] = self.rect;
        right <= 0.0 || bottom <= 0.0 || left >= width as f32 || top >= height as f32
    }
}
