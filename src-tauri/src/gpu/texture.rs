//! 把影片的一幀放進顯示卡的材質，YUV 維持原樣，由 shader 轉成 RGB。

use super::{Gpu, describe, texture_description};
use crate::hwdecode;
use crate::scale::{self, Scaler};
use ffmpeg::format::Pixel;
use ffmpeg::frame;
use ffmpeg_next as ffmpeg;
use windows::Win32::Graphics::Direct3D::D3D_SRV_DIMENSION_TEXTURE2D;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;

/// P010 的 10-bit 放在 16-bit 的高位，見 `SourceTexture::set_color`
const P010: (u32, f32) = (10, 65535.0 / 64.0);

#[derive(Debug, Clone, Copy, PartialEq)]
enum Layout {
    /// 16-bit RGBA
    Rgba,
    /// 顯示卡解碼的 NV12 或 P010：Y 一個平面，U 和 V 交錯在另一個平面
    Biplanar { deep: bool },
    /// 同 `Biplanar`，但是已經複製到記憶體，兩個平面各用一個材質
    BiplanarMemory { deep: bool },
    /// 三個平面，寬高各一半的 U 和 V。deep 時是 10-bit，放在 16-bit 裡
    Planar { deep: bool },
}

/// 顯示卡裡的一幀素材
pub struct SourceTexture {
    layout: Layout,
    /// 畫面的大小，以及材質的大小（顯示卡解碼的格式要求寬高是偶數）
    size: (u32, u32),
    texture_size: (u32, u32),
    textures: Vec<ID3D11Texture2D>,
    views: [Option<ID3D11ShaderResourceView>; 3],
    to_rgb: [[f32; 4]; 3],
    chroma_shift: [f32; 2],
    pub has_alpha: bool,
}

impl SourceTexture {
    /// 放進新的一幀。規格和 `previous` 相同時重複使用它的材質。
    pub fn upload(
        gpu: &Gpu,
        frame: &frame::Video,
        scaler: &mut Scaler,
        previous: Option<Self>,
    ) -> Result<Self, String> {
        if hwdecode::is_hardware(frame) {
            if let Some(texture) = Self::copy_decoded(gpu, frame, previous)? {
                return Ok(texture);
            }
            // 顯示卡解出來的是 shader 不認得的格式
            return Self::upload_memory(gpu, &hwdecode::download(frame)?, scaler, None);
        }
        Self::upload_memory(gpu, frame, scaler, previous)
    }

    fn copy_decoded(gpu: &Gpu, frame: &frame::Video, previous: Option<Self>) -> Result<Option<Self>, String> {
        let (width, height) = (frame.width(), frame.height());
        let (decoded, index) = hwdecode::texture(frame)?;
        let mut description = D3D11_TEXTURE2D_DESC::default();
        // SAFETY: decoded 是有效的材質。
        unsafe { decoded.GetDesc(&mut description) };
        let deep = match description.Format {
            DXGI_FORMAT_NV12 => false,
            DXGI_FORMAT_P010 => true,
            _ => return Ok(None),
        };
        let texture_size = (width.next_multiple_of(2), height.next_multiple_of(2));
        let mut texture = Self::reuse(previous, Layout::Biplanar { deep }, (width, height), texture_size, |this| {
            let texture = this.create(gpu, texture_size, description.Format)?;
            let formats = if deep {
                [DXGI_FORMAT_R16_UNORM, DXGI_FORMAT_R16G16_UNORM]
            } else {
                [DXGI_FORMAT_R8_UNORM, DXGI_FORMAT_R8G8_UNORM]
            };
            for (view, format) in this.views.iter_mut().zip(formats) {
                *view = Some(create_view(gpu, &texture, format)?);
            }
            this.textures = vec![texture];
            Ok(())
        })?;
        let region = D3D11_BOX { left: 0, top: 0, front: 0, right: texture_size.0, bottom: texture_size.1, back: 1 };
        // SAFETY: 兩個材質屬於同一個裝置、格式相同，範圍不超過解碼的材質。
        unsafe {
            gpu.context().CopySubresourceRegion(&texture.textures[0], 0, 0, 0, 0, &*decoded, index, Some(&region));
        }
        texture.set_color(frame, if deep { P010 } else { (8, 255.0) });
        Ok(Some(texture))
    }

    fn upload_memory(
        gpu: &Gpu,
        frame: &frame::Video,
        scaler: &mut Scaler,
        previous: Option<Self>,
    ) -> Result<Self, String> {
        let size = (frame.width(), frame.height());
        let half = (size.0.div_ceil(2), size.1.div_ceil(2));
        let planar = |format| vec![(size, format), (half, format), (half, format)];
        // 每個平面的大小和格式
        let (layout, planes) = match frame.format() {
            Pixel::YUV420P | Pixel::YUVJ420P => (Layout::Planar { deep: false }, planar(DXGI_FORMAT_R8_UNORM)),
            Pixel::YUV420P10LE => (Layout::Planar { deep: true }, planar(DXGI_FORMAT_R16_UNORM)),
            Pixel::NV12 => (
                Layout::BiplanarMemory { deep: false },
                vec![(size, DXGI_FORMAT_R8_UNORM), (half, DXGI_FORMAT_R8G8_UNORM)],
            ),
            Pixel::P010LE => (
                Layout::BiplanarMemory { deep: true },
                vec![(size, DXGI_FORMAT_R16_UNORM), (half, DXGI_FORMAT_R16G16_UNORM)],
            ),
            _ => (Layout::Rgba, vec![(size, DXGI_FORMAT_R16G16B16A16_UNORM)]),
        };
        let converted;
        let pixels = if layout == Layout::Rgba {
            converted = scaler.to_deep_rgba(frame)?;
            &converted
        } else {
            frame
        };
        let mut texture = Self::reuse(previous, layout, size, size, |this| {
            for (i, (size, format)) in planes.iter().enumerate() {
                let texture = this.create(gpu, *size, *format)?;
                this.views[i] = Some(create_view(gpu, &texture, *format)?);
                this.textures.push(texture);
            }
            Ok(())
        })?;
        for (plane, target) in texture.textures.iter().enumerate() {
            // SAFETY: 平面的尺寸和材質相同，每列 stride bytes。
            unsafe {
                gpu.context().UpdateSubresource(
                    target,
                    0,
                    None,
                    pixels.data(plane).as_ptr().cast(),
                    pixels.stride(plane) as u32,
                    0,
                );
            }
        }
        match layout {
            Layout::Rgba => {}
            Layout::Planar { deep: true } => texture.set_color(frame, (10, 65535.0)),
            Layout::BiplanarMemory { deep: true } => texture.set_color(frame, P010),
            _ => texture.set_color(frame, (8, 255.0)),
        }
        texture.has_alpha = scale::has_alpha(frame.format());
        Ok(texture)
    }

    fn reuse(
        previous: Option<Self>,
        layout: Layout,
        size: (u32, u32),
        texture_size: (u32, u32),
        fill: impl FnOnce(&mut Self) -> Result<(), String>,
    ) -> Result<Self, String> {
        if let Some(previous) = previous
            && previous.layout == layout
            && previous.size == size
        {
            return Ok(previous);
        }
        let mut texture = Self {
            layout,
            size,
            texture_size,
            textures: Vec::new(),
            views: [None, None, None],
            to_rgb: Default::default(),
            chroma_shift: [0.0; 2],
            has_alpha: false,
        };
        fill(&mut texture)?;
        Ok(texture)
    }

    fn create(&self, gpu: &Gpu, (width, height): (u32, u32), format: DXGI_FORMAT) -> Result<ID3D11Texture2D, String> {
        let mut description = texture_description(width, height, format);
        description.BindFlags = D3D11_BIND_SHADER_RESOURCE.0 as u32;
        gpu.create_texture(&description)
    }

    /// 材質裡的 0~1 乘上 `scale` 是 `bits` 位元的數值。
    fn set_color(&mut self, frame: &frame::Video, (bits, scale): (u32, f32)) {
        self.to_rgb = yuv_to_rgb(scale::luma_weights(frame), scale::is_full_range(frame), bits, scale);
        let (x, y) = scale::chroma_offset(frame);
        // 色度的一個像素是亮度的兩個，偏移以亮度的像素為單位
        self.chroma_shift = [x / self.texture_size.0 as f32, y / self.texture_size.1 as f32];
    }

    pub(super) fn views(&self) -> [Option<ID3D11ShaderResourceView>; 3] {
        self.views.clone()
    }

    pub(super) fn kind(&self) -> f32 {
        match self.layout {
            Layout::Rgba => 0.0,
            Layout::Biplanar { .. } | Layout::BiplanarMemory { .. } => 1.0,
            Layout::Planar { .. } => 2.0,
        }
    }

    pub(super) fn to_rgb(&self) -> [[f32; 4]; 3] {
        self.to_rgb
    }

    pub(super) fn chroma_shift(&self) -> [f32; 2] {
        self.chroma_shift
    }

    /// 畫面佔材質的比例
    pub(super) fn uv_scale(&self) -> [f32; 2] {
        [self.size.0 as f32 / self.texture_size.0 as f32, self.size.1 as f32 / self.texture_size.1 as f32]
    }

    pub(super) fn half_texel(&self) -> [f32; 2] {
        [0.5 / self.texture_size.0 as f32, 0.5 / self.texture_size.1 as f32]
    }
}

fn create_view(gpu: &Gpu, texture: &ID3D11Texture2D, format: DXGI_FORMAT) -> Result<ID3D11ShaderResourceView, String> {
    // 格式決定用哪一個平面：單一通道是 Y，兩個通道是 UV
    let description = D3D11_SHADER_RESOURCE_VIEW_DESC {
        Format: format,
        ViewDimension: D3D_SRV_DIMENSION_TEXTURE2D,
        Anonymous: D3D11_SHADER_RESOURCE_VIEW_DESC_0 {
            Texture2D: D3D11_TEX2D_SRV { MostDetailedMip: 0, MipLevels: 1 },
        },
    };
    let mut view = None;
    // SAFETY: description 和 texture 有效；格式不相容時會回傳錯誤。
    unsafe { gpu.device().CreateShaderResourceView(texture, Some(&description), Some(&mut view)) }
        .map_err(describe("建立顯示卡的畫面"))?;
    view.ok_or_else(|| "無法建立顯示卡的畫面".to_string())
}

/// `[Y, U, V, 1]` 乘上每一列，得到 R、G、B。`red` 和 `blue` 是亮度裡紅色和藍色的比例。
fn yuv_to_rgb((red, blue): (f32, f32), full_range: bool, bits: u32, scale: f32) -> [[f32; 4]; 3] {
    let step = (1 << (bits - 8)) as f32;
    let max = ((1 << bits) - 1) as f32;
    let (black, luma_range, chroma_range) =
        if full_range { (0.0, max, max) } else { (16.0 * step, 219.0 * step, 224.0 * step) };
    let luma = scale / luma_range;
    let chroma = scale / chroma_range;
    let luma_offset = -black / luma_range;
    let chroma_offset = -128.0 * step / chroma_range;
    let green = 1.0 - red - blue;
    let row = |u: f32, v: f32| [luma, u * chroma, v * chroma, luma_offset + (u + v) * chroma_offset];
    [
        row(0.0, 2.0 * (1.0 - red)),
        row(-2.0 * blue * (1.0 - blue) / green, -2.0 * red * (1.0 - red) / green),
        row(2.0 * (1.0 - blue), 0.0),
    ]
}
