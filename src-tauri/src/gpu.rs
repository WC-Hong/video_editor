//! 用顯示卡（Direct3D 11）合成畫面。沒有可用的顯示卡時用 WARP，也就是用 CPU 模擬的顯示卡。

mod texture;

use crate::color::{Adjustment, Grade};
use crate::hwdecode;
use crate::image::RgbaImage;
use crate::lut::LutTable;
use crate::scale;
use crate::shape::{Crop, Mask, MaskShape, Placement};
use ffmpeg_next::format::Pixel;
use ffmpeg_next::frame;
use std::ffi::c_void;
use std::mem::size_of;
pub use texture::SourceTexture;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::core::{Interface, PCSTR, s};

const SHADERS: &str = include_str!("gpu/shaders.hlsl");
/// 疊放時的格式：10-bit 的素材調整後也不會有色階，最後才轉成 8-bit
const CANVAS_FORMAT: DXGI_FORMAT = DXGI_FORMAT_R16G16B16A16_FLOAT;
/// 縮小時每個方向最多取樣幾次
const MAX_TAPS: f32 = 16.0;

pub(crate) fn describe(action: &str) -> impl Fn(windows::core::Error) -> String + '_ {
    move |e| format!("{action}失敗（{e}）")
}

#[derive(Clone, Copy, PartialEq)]
enum Driver {
    Hardware,
    Warp,
}

/// 一個 Direct3D 裝置和合成要用的東西。一次只能由一個執行緒使用。
pub struct Gpu {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    /// 用同一個裝置解碼，畫面才不用複製回記憶體；WARP 不能解碼
    decoder: Option<hwdecode::Device>,
    layer_vertex: ID3D11VertexShader,
    screen_vertex: ID3D11VertexShader,
    layer_pixel: ID3D11PixelShader,
    black_pixel: ID3D11PixelShader,
    opaque_pixel: ID3D11PixelShader,
    transparent_pixel: ID3D11PixelShader,
    luma_pixel: ID3D11PixelShader,
    chroma_pixel: ID3D11PixelShader,
    constants: ID3D11Buffer,
    sampler: ID3D11SamplerState,
    /// 預乘透明度的「疊在上面」
    over: ID3D11BlendState,
    canvas: Option<Canvas>,
    readback: Option<Readback>,
    /// 給編碼器的 Y，以及寬高各一半的 UV
    yuv_readback: Option<[Readback; 2]>,
}

// SAFETY: D3D11 的裝置和 context 可以換執行緒使用，只是不能同時；Gpu 一次只有一個擁有者。
unsafe impl Send for Gpu {}

/// 疊放片段的畫布
struct Canvas {
    size: (u32, u32),
    target: ID3D11RenderTargetView,
    view: ID3D11ShaderResourceView,
}

/// 把結果複製回記憶體時使用
struct Readback {
    size: (u32, u32),
    texture: ID3D11Texture2D,
    target: ID3D11RenderTargetView,
    staging: ID3D11Texture2D,
}

/// 顯示卡裡的 LUT
pub struct LutTexture {
    view: ID3D11ShaderResourceView,
    size: u32,
}

/// 要畫的一個片段
pub struct Layer<'a> {
    pub source: &'a SourceTexture,
    pub crop: Crop,
    pub placement: Placement,
    pub mask: Option<&'a Mask>,
    pub color: Option<&'a Adjustment>,
    /// LUT 和它的強度（0~1）
    pub lut: Option<(&'a LutTexture, f32)>,
}

/// 要和 shaders.hlsl 的 Layer 一致
#[repr(C)]
#[derive(Default)]
struct LayerConstants {
    rect: [f32; 4],
    corners: [[f32; 2]; 4],
    crop: [f32; 4],
    bounds: [f32; 4],
    footprint: [f32; 2],
    taps: [f32; 2],
    to_rgb: [[f32; 4]; 3],
    chroma_shift: [f32; 2],
    source_kind: f32,
    lut_size: f32,
    lut_strength: f32,
    exposure: f32,
    contrast: f32,
    saturation: f32,
    balance: [f32; 4],
    mask_shape: f32,
    mask_feather: f32,
    mask_radius: f32,
    mask_padding: f32,
    mask_center: [f32; 2],
    mask_size: [f32; 2],
    mask_rotation: [f32; 2],
    clip_size: [f32; 2],
    star_points: [[f32; 4]; 10],
}

impl Gpu {
    /// 建立裝置。自動測試一律用 WARP，結果才不會因電腦而異。
    pub fn new() -> Result<Self, String> {
        if !cfg!(test) {
            match Self::with_driver(Driver::Hardware) {
                Ok(gpu) => return Ok(gpu),
                Err(e) => eprintln!("沒有可用的顯示卡，改用 WARP：{e}"),
            }
        }
        Self::with_driver(Driver::Warp)
    }

    #[cfg(test)]
    pub fn hardware() -> Result<Self, String> {
        Self::with_driver(Driver::Hardware)
    }

    fn with_driver(driver: Driver) -> Result<Self, String> {
        let (device, context) = create_device(driver)?;
        if let Ok(shared) = device.cast::<ID3D11Multithread>() {
            // SAFETY: device 有效。FFmpeg 的解碼器要求打開
            let _ = unsafe { shared.SetMultithreadProtected(true) };
        }
        let decoder = match driver {
            Driver::Hardware => hwdecode::Device::from_d3d11(&device)
                .inspect_err(|e| eprintln!("不能用顯示卡解碼，改用 CPU（{e}）"))
                .ok(),
            Driver::Warp => None,
        };
        let failed = describe("建立顯示卡的資源");
        // SAFETY: 所有描述都是有效的值，輸出參數在呼叫期間有效。
        unsafe {
            let vertex = |name| -> Result<ID3D11VertexShader, String> {
                let mut shader = None;
                device.CreateVertexShader(&compile(name, s!("vs_5_0"))?, None, Some(&mut shader)).map_err(&failed)?;
                shader.ok_or_else(|| "無法建立 shader".to_string())
            };
            let pixel = |name| -> Result<ID3D11PixelShader, String> {
                let mut shader = None;
                device.CreatePixelShader(&compile(name, s!("ps_5_0"))?, None, Some(&mut shader)).map_err(&failed)?;
                shader.ok_or_else(|| "無法建立 shader".to_string())
            };
            let mut constants = None;
            let description = D3D11_BUFFER_DESC {
                ByteWidth: size_of::<LayerConstants>() as u32,
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                ..Default::default()
            };
            device.CreateBuffer(&description, None, Some(&mut constants)).map_err(&failed)?;
            let mut sampler = None;
            let description = D3D11_SAMPLER_DESC {
                Filter: D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT,
                AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                ..Default::default()
            };
            device.CreateSamplerState(&description, Some(&mut sampler)).map_err(&failed)?;
            let mut over = None;
            let mut description = D3D11_BLEND_DESC::default();
            description.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
                BlendEnable: true.into(),
                SrcBlend: D3D11_BLEND_ONE,
                DestBlend: D3D11_BLEND_INV_SRC_ALPHA,
                BlendOp: D3D11_BLEND_OP_ADD,
                SrcBlendAlpha: D3D11_BLEND_ONE,
                DestBlendAlpha: D3D11_BLEND_INV_SRC_ALPHA,
                BlendOpAlpha: D3D11_BLEND_OP_ADD,
                RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8,
            };
            device.CreateBlendState(&description, Some(&mut over)).map_err(&failed)?;
            let missing = || "無法建立顯示卡的資源".to_string();
            Ok(Self {
                layer_vertex: vertex(s!("LayerVertex"))?,
                screen_vertex: vertex(s!("ScreenVertex"))?,
                layer_pixel: pixel(s!("LayerPixel"))?,
                black_pixel: pixel(s!("BlackPixel"))?,
                opaque_pixel: pixel(s!("OpaquePixel"))?,
                transparent_pixel: pixel(s!("TransparentPixel"))?,
                luma_pixel: pixel(s!("LumaPixel"))?,
                chroma_pixel: pixel(s!("ChromaPixel"))?,
                constants: constants.ok_or_else(missing)?,
                sampler: sampler.ok_or_else(missing)?,
                over: over.ok_or_else(missing)?,
                canvas: None,
                readback: None,
                yuv_readback: None,
                device,
                context,
                decoder,
            })
        }
    }

    pub fn device(&self) -> &ID3D11Device {
        &self.device
    }

    pub fn context(&self) -> &ID3D11DeviceContext {
        &self.context
    }

    pub fn decoder(&self) -> Option<&hwdecode::Device> {
        self.decoder.as_ref()
    }

    /// 顯示卡已經不能用了（例如更新驅動程式），要全部重新建立
    pub fn is_lost(&self) -> bool {
        // SAFETY: device 有效。
        unsafe { self.device.GetDeviceRemovedReason() }.is_err()
    }

    pub fn create_lut(&self, table: &LutTable) -> Result<LutTexture, String> {
        let failed = describe("建立 LUT");
        let size = table.size;
        let description = D3D11_TEXTURE3D_DESC {
            Width: size,
            Height: size,
            Depth: size,
            MipLevels: 1,
            Format: DXGI_FORMAT_R16G16B16A16_UNORM,
            Usage: D3D11_USAGE_IMMUTABLE,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            ..Default::default()
        };
        let row = size * 8;
        assert_eq!(table.values.len(), (size * size * size * 4) as usize);
        let data = D3D11_SUBRESOURCE_DATA {
            pSysMem: table.values.as_ptr().cast(),
            SysMemPitch: row,
            SysMemSlicePitch: row * size,
        };
        // SAFETY: data 指向 size³ 個 RGBA16，上面檢查過長度。
        unsafe {
            let mut texture = None;
            self.device.CreateTexture3D(&description, Some(&data), Some(&mut texture)).map_err(&failed)?;
            let texture = texture.ok_or("無法建立 LUT")?;
            let mut view = None;
            self.device.CreateShaderResourceView(&texture, None, Some(&mut view)).map_err(&failed)?;
            Ok(LutTexture { view: view.ok_or("無法建立 LUT")?, size })
        }
    }

    /// 開始合成一個新的畫面，一開始是透明的。
    pub fn begin(&mut self, width: u32, height: u32) -> Result<(), String> {
        if self.canvas.as_ref().is_none_or(|c| c.size != (width, height)) {
            self.canvas = None;
            let texture = self.create_target(width, height, CANVAS_FORMAT, D3D11_BIND_SHADER_RESOURCE)?;
            let mut view = None;
            // SAFETY: texture 可以當作 shader 的輸入。
            unsafe { self.device.CreateShaderResourceView(&texture, None, Some(&mut view)) }
                .map_err(describe("建立畫布"))?;
            self.canvas = Some(Canvas {
                size: (width, height),
                target: self.create_target_view(&texture)?,
                view: view.ok_or("無法建立畫布")?,
            });
        }
        let canvas = self.canvas.as_ref().unwrap();
        // SAFETY: 所有資源都屬於這個裝置。畫布可能還綁在 shader 的輸入，要先解除。
        unsafe {
            self.context.PSSetShaderResources(0, Some(&[None, None, None, None]));
            self.context.ClearRenderTargetView(&canvas.target, &[0.0; 4]);
            self.bind(&canvas.target, canvas.size);
            self.context.OMSetBlendState(&self.over, None, u32::MAX);
        }
        Ok(())
    }

    /// 整個畫面都是不透明的黑色
    pub fn draw_black(&self) {
        let constants = LayerConstants { rect: [-1.0, 1.0, 1.0, -1.0], ..Default::default() };
        // SAFETY: 同 draw。
        unsafe {
            self.context.PSSetShader(&self.black_pixel, None);
            self.draw_quad(&constants);
        }
    }

    pub fn draw(&self, layer: &Layer) {
        let Some(canvas) = &self.canvas else { return };
        let constants = layer.constants(canvas.size);
        let lut = layer.lut.map(|(lut, _)| lut.view.clone());
        let [a, b, c] = layer.source.views();
        // SAFETY: 所有資源都屬於這個裝置，constants 的大小和 constant buffer 相同。
        unsafe {
            self.context.PSSetShaderResources(0, Some(&[a, b, c, lut]));
            self.context.PSSetShader(&self.layer_pixel, None);
            self.draw_quad(&constants);
        }
    }

    unsafe fn draw_quad(&self, constants: &LayerConstants) {
        // SAFETY: 由呼叫的人保證。
        unsafe {
            self.context.UpdateSubresource(&self.constants, 0, None, (constants as *const LayerConstants).cast(), 0, 0);
            self.context.VSSetShader(&self.layer_vertex, None);
            self.context.Draw(4, 0);
        }
    }

    unsafe fn bind(&self, target: &ID3D11RenderTargetView, (width, height): (u32, u32)) {
        let viewport =
            D3D11_VIEWPORT { Width: width as f32, Height: height as f32, MaxDepth: 1.0, ..Default::default() };
        let buffers = [Some(self.constants.clone())];
        // SAFETY: 由呼叫的人保證。
        unsafe {
            self.context.OMSetRenderTargets(Some(&[Some(target.clone())]), None);
            self.context.RSSetViewports(Some(&[viewport]));
            self.context.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
            self.context.VSSetConstantBuffers(0, Some(&buffers));
            self.context.PSSetConstantBuffers(0, Some(&buffers));
            self.context.PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
        }
    }

    /// 把合成好的畫面轉成 8-bit，畫到 `target`；尺寸不同時會縮放。
    /// `opaque` 時疊在黑色上，否則保留透明的部分。
    pub fn finish(&self, target: &ID3D11RenderTargetView, size: (u32, u32), opaque: bool) {
        self.convert(target, size, if opaque { &self.opaque_pixel } else { &self.transparent_pixel });
    }

    /// 用 `shader` 把整個畫布畫到 `target`
    fn convert(&self, target: &ID3D11RenderTargetView, size: (u32, u32), shader: &ID3D11PixelShader) {
        let Some(canvas) = &self.canvas else { return };
        // SAFETY: 所有資源都屬於這個裝置。先換掉 render target，畫布才能當作輸入。
        unsafe {
            self.bind(target, size);
            self.context.OMSetBlendState(None, None, u32::MAX);
            self.context.PSSetShaderResources(0, Some(&[Some(canvas.view.clone())]));
            self.context.VSSetShader(&self.screen_vertex, None);
            self.context.PSSetShader(shader, None);
            self.context.Draw(3, 0);
            self.context.PSSetShaderResources(0, Some(&[None]));
            self.context.OMSetRenderTargets(None, None);
        }
    }

    /// 同 `finish`，但是複製回記憶體。
    pub fn read(&mut self, opaque: bool) -> Result<RgbaImage, String> {
        let (width, height) = self.canvas.as_ref().ok_or("還沒有合成畫面")?.size;
        if self.readback.as_ref().is_none_or(|r| r.size != (width, height)) {
            self.readback = Some(self.create_readback((width, height), DXGI_FORMAT_R8G8B8A8_UNORM)?);
        }
        let readback = self.readback.as_ref().unwrap();
        self.finish(&readback.target, readback.size, opaque);
        self.start_copy(readback);
        let mut image = RgbaImage::transparent(width, height);
        let row = width as usize * 4;
        self.read_rows(readback, row, |y, source| image.data[y * row..][..row].copy_from_slice(source))?;
        Ok(image)
    }

    /// 把合成好的畫面疊在黑色上，轉成編碼器要的 YUV（NV12 或 YUV420P）再複製回記憶體。
    /// 在顯示卡轉換，要複製的資料不到 RGBA 的一半。`size` 比畫布大時，重複最右邊和最下面的像素。
    pub fn read_yuv(&mut self, (width, height): (u32, u32), format: Pixel) -> Result<frame::Video, String> {
        assert!(matches!(format, Pixel::NV12 | Pixel::YUV420P), "不支援的格式 {format:?}");
        if self.canvas.is_none() {
            return Err("還沒有合成畫面".to_string());
        }
        if self.yuv_readback.as_ref().is_none_or(|[luma, _]| luma.size != (width, height)) {
            self.yuv_readback = Some([
                self.create_readback((width, height), DXGI_FORMAT_R8_UNORM)?,
                self.create_readback((width.div_ceil(2), height.div_ceil(2)), DXGI_FORMAT_R8G8_UNORM)?,
            ]);
        }
        let [luma, chroma] = self.yuv_readback.as_ref().unwrap();
        for (readback, shader) in [(luma, &self.luma_pixel), (chroma, &self.chroma_pixel)] {
            self.convert(&readback.target, readback.size, shader);
            self.start_copy(readback);
        }
        let mut out = frame::Video::new(format, width, height);
        let stride = out.stride(0);
        let data = out.data_mut(0);
        self.read_rows(luma, width as usize, |y, row| data[y * stride..][..row.len()].copy_from_slice(row))?;
        let row_bytes = chroma.size.0 as usize * 2;
        let stride = out.stride(1);
        if format == Pixel::NV12 {
            let data = out.data_mut(1);
            self.read_rows(chroma, row_bytes, |y, row| data[y * stride..][..row_bytes].copy_from_slice(row))?;
        } else {
            for plane in 0..2 {
                let stride = out.stride(plane + 1);
                let data = out.data_mut(plane + 1);
                self.read_rows(chroma, row_bytes, |y, row| {
                    for (out, pair) in data[y * stride..].iter_mut().zip(row.as_chunks::<2>().0) {
                        *out = pair[plane];
                    }
                })?;
            }
        }
        scale::tag_as_video(&mut out);
        Ok(out)
    }

    fn start_copy(&self, readback: &Readback) {
        // SAFETY: staging 和 texture 的規格相同，都屬於這個裝置。
        unsafe { self.context.CopyResource(&readback.staging, &readback.texture) };
    }

    /// 等複製完成，把每一列的前 `row_bytes` bytes 依序交給 `each`。`row_bytes` 不能超過材質的寬度。
    fn read_rows(&self, readback: &Readback, row_bytes: usize, mut each: impl FnMut(usize, &[u8])) -> Result<(), String> {
        // SAFETY: Map 成功後 pData 有 height 列、每列 RowPitch bytes，在 Unmap 之前有效。
        unsafe {
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(&readback.staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .map_err(describe("從顯示卡取得畫面"))?;
            for y in 0..readback.size.1 as usize {
                let row = mapped.pData.cast::<u8>().add(y * mapped.RowPitch as usize);
                each(y, std::slice::from_raw_parts(row, row_bytes));
            }
            self.context.Unmap(&readback.staging, 0);
        }
        Ok(())
    }

    fn create_readback(&self, (width, height): (u32, u32), format: DXGI_FORMAT) -> Result<Readback, String> {
        let texture = self.create_target(width, height, format, D3D11_BIND_FLAG(0))?;
        let mut description = texture_description(width, height, format);
        description.Usage = D3D11_USAGE_STAGING;
        description.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        Ok(Readback {
            size: (width, height),
            target: self.create_target_view(&texture)?,
            staging: self.create_texture(&description)?,
            texture,
        })
    }

    fn create_target(
        &self,
        width: u32,
        height: u32,
        format: DXGI_FORMAT,
        extra: D3D11_BIND_FLAG,
    ) -> Result<ID3D11Texture2D, String> {
        let mut description = texture_description(width, height, format);
        description.BindFlags = (D3D11_BIND_RENDER_TARGET | extra).0 as u32;
        self.create_texture(&description)
    }

    fn create_texture(&self, description: &D3D11_TEXTURE2D_DESC) -> Result<ID3D11Texture2D, String> {
        let mut texture = None;
        // SAFETY: 輸出參數在呼叫期間有效；規格無效時會回傳錯誤。
        unsafe { self.device.CreateTexture2D(description, None, Some(&mut texture)) }
            .map_err(describe("建立顯示卡的畫面"))?;
        texture.ok_or_else(|| "無法建立顯示卡的畫面".to_string())
    }

    pub fn create_target_view(&self, texture: &ID3D11Texture2D) -> Result<ID3D11RenderTargetView, String> {
        let mut view = None;
        // SAFETY: 輸出參數在呼叫期間有效。
        unsafe { self.device.CreateRenderTargetView(texture, None, Some(&mut view)) }
            .map_err(describe("建立顯示卡的畫面"))?;
        view.ok_or_else(|| "無法建立顯示卡的畫面".to_string())
    }
}

fn texture_description(width: u32, height: u32, format: DXGI_FORMAT) -> D3D11_TEXTURE2D_DESC {
    D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        ..Default::default()
    }
}

impl Layer<'_> {
    fn constants(&self, (width, height): (u32, u32)) -> LayerConstants {
        let Self { source, crop, placement, .. } = self;
        let (output_w, output_h) = (width as f32, height as f32);
        let [left, top, right, bottom] = placement.rect;
        // 材質可能比畫面大一點點
        let [scale_x, scale_y] = source.uv_scale();
        let crop_uv = [crop.x * scale_x, crop.y * scale_y, crop.width * scale_x, crop.height * scale_y];
        // 裁切的邊緣不能混進被裁掉的像素
        let [half_x, half_y] = source.half_texel();
        let inset = |start: f32, length: f32, half: f32| {
            let half = half.min(length / 2.0);
            (start + half, start + length - half)
        };
        let (min_x, max_x) = inset(crop_uv[0], crop_uv[2], half_x);
        let (min_y, max_y) = inset(crop_uv[1], crop_uv[3], half_y);
        // 沿著素材的寬和高，在輸出的畫面上各有幾個像素
        let (across, down) = placement.source_axes();
        let footprint = [crop_uv[2] / across, crop_uv[3] / down];
        let taps = |footprint: f32, half: f32| (footprint / (half * 2.0) - 0.01).ceil().clamp(1.0, MAX_TAPS);

        let grade = Grade::new(self.color);
        let mut constants = LayerConstants {
            rect: [
                left / output_w * 2.0 - 1.0,
                1.0 - top / output_h * 2.0,
                right / output_w * 2.0 - 1.0,
                1.0 - bottom / output_h * 2.0,
            ],
            corners: placement.corners,
            crop: crop_uv,
            bounds: [min_x, min_y, max_x, max_y],
            footprint,
            taps: [taps(footprint[0], half_x), taps(footprint[1], half_y)],
            to_rgb: source.to_rgb(),
            chroma_shift: source.chroma_shift(),
            source_kind: source.kind(),
            exposure: grade.exposure,
            contrast: grade.contrast,
            saturation: grade.saturation,
            balance: [grade.balance[0], grade.balance[1], grade.balance[2], 0.0],
            ..Default::default()
        };
        if let Some((lut, strength)) = self.lut {
            constants.lut_size = lut.size as f32;
            constants.lut_strength = strength;
        }
        if let Some(mask) = self.mask {
            let half_side = mask.width.min(mask.height) / 2.0;
            // 至少淡出一個像素，邊緣才不會有鋸齒
            let pixel = placement.clip_size[0] / across;
            constants.mask_shape = match mask.shape {
                MaskShape::Circle => 1.0,
                MaskShape::Rectangle => 2.0,
                MaskShape::Star => 3.0,
                MaskShape::Heart => 4.0,
            };
            constants.mask_feather = (mask.feather / 100.0 * half_side).max(pixel / 2.0);
            constants.mask_radius = mask.roundness / 100.0 * half_side;
            constants.mask_center = [mask.x, mask.y];
            constants.mask_size = [mask.width, mask.height];
            let (sin, cos) = mask.rotation.to_radians().sin_cos();
            constants.mask_rotation = [cos, sin];
            constants.clip_size = placement.clip_size;
            constants.star_points = star_points();
        }
        constants
    }
}

/// 五角星的頂點，剛好放進寬高都是 1、中心在原點的正方形。要和前端的 mask.ts 一致
fn star_points() -> [[f32; 4]; 10] {
    const INNER: f64 = 0.45;
    // 尖端在上面，半徑是 1 時：寬是 2 × cos 18°，y 從 -1 到 cos 36°
    let width = 2.0 * 18.0_f64.to_radians().cos();
    let height = 1.0 + 36.0_f64.to_radians().cos();
    std::array::from_fn(|i| {
        let radius = if i % 2 == 0 { 1.0 } else { INNER };
        let (sin, cos) = (i as f64 * 36.0).to_radians().sin_cos();
        [(radius * sin / width) as f32, ((1.0 - radius * cos) / height - 0.5) as f32, 0.0, 0.0]
    })
}

fn create_device(driver: Driver) -> Result<(ID3D11Device, ID3D11DeviceContext), String> {
    let (driver_type, video) = match driver {
        Driver::Hardware => (D3D_DRIVER_TYPE_HARDWARE, D3D11_CREATE_DEVICE_VIDEO_SUPPORT),
        Driver::Warp => (D3D_DRIVER_TYPE_WARP, D3D11_CREATE_DEVICE_FLAG(0)),
    };
    let create = |flags| {
        let (mut device, mut context) = (None, None);
        // SAFETY: 輸出參數在呼叫期間有效。
        unsafe {
            D3D11CreateDevice(
                None,
                driver_type,
                HMODULE::default(),
                flags,
                Some(&[D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        }?;
        windows::core::Result::Ok(device.zip(context))
    };
    // 有些顯示卡不能解碼影片，但仍然可以合成
    create(D3D11_CREATE_DEVICE_BGRA_SUPPORT | video)
        .or_else(|_| create(D3D11_CREATE_DEVICE_BGRA_SUPPORT))
        .map_err(describe("啟動顯示卡"))?
        .ok_or_else(|| "無法啟動顯示卡".to_string())
}

fn compile(entry: PCSTR, target: PCSTR) -> Result<Vec<u8>, String> {
    let (mut code, mut errors) = (None, None);
    let blob_bytes = |blob: &ID3DBlob| {
        // SAFETY: blob 的指標和長度是一致的。
        unsafe { std::slice::from_raw_parts(blob.GetBufferPointer().cast::<u8>(), blob.GetBufferSize()) }.to_vec()
    };
    // SAFETY: 原始碼的指標和長度來自同一個字串，輸出參數在呼叫期間有效。
    let result = unsafe {
        D3DCompile(
            SHADERS.as_ptr().cast::<c_void>(),
            SHADERS.len(),
            None,
            None,
            None,
            entry,
            target,
            0,
            0,
            &mut code,
            Some(&mut errors),
        )
    };
    result.map_err(|e| {
        let detail = errors.as_ref().map(|b| String::from_utf8_lossy(&blob_bytes(b)).into_owned()).unwrap_or_default();
        format!("shader 編譯失敗（{e}）{detail}")
    })?;
    code.as_ref().map(blob_bytes).ok_or_else(|| "shader 編譯失敗".to_string())
}
