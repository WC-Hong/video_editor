//! 把合成的畫面直接顯示在視窗上（ADR 0005）。
//! 畫面在 WebView 的下面，前端在預覽區留出透明的部分，控制點和按鈕疊在上面。

use crate::gpu::{Gpu, describe};
use serde::Deserialize;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::core::Interface;

/// 影片在視窗裡的位置和大小（實際的像素）
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// 視窗上顯示影片的一層
pub struct Display {
    chain: IDXGISwapChain1,
    compositor: IDCompositionDevice,
    visual: IDCompositionVisual,
    // 釋放後畫面就會從視窗上消失
    _target: IDCompositionTarget,
    area: Area,
}

// SAFETY: DXGI 和 DirectComposition 的物件可以換執行緒使用；Display 一次只有一個擁有者。
unsafe impl Send for Display {}

impl Display {
    pub fn new(gpu: &Gpu, window: HWND, area: Area) -> Result<Self, String> {
        let create = || -> windows::core::Result<Self> {
            // SAFETY: window 是這個程式的視窗，所有描述都是有效的值。
            unsafe {
                let device: IDXGIDevice1 = gpu.device().cast()?;
                // 顯示卡來不及時在 Present 等待，才知道跟不上
                device.SetMaximumFrameLatency(1)?;
                let factory: IDXGIFactory2 = device.GetAdapter()?.GetParent()?;
                let description = DXGI_SWAP_CHAIN_DESC1 {
                    Width: area.width,
                    Height: area.height,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                    BufferCount: 2,
                    Scaling: DXGI_SCALING_STRETCH,
                    SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
                    AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                    ..Default::default()
                };
                let chain = factory.CreateSwapChainForComposition(gpu.device(), &description, None)?;
                let compositor: IDCompositionDevice = DCompositionCreateDevice(&device)?;
                // false：在子視窗（WebView）的下面
                let target = compositor.CreateTargetForHwnd(window, false)?;
                let visual = compositor.CreateVisual()?;
                visual.SetContent(&chain)?;
                visual.SetOffsetX2(area.x as f32)?;
                visual.SetOffsetY2(area.y as f32)?;
                target.SetRoot(&visual)?;
                Ok(Self { chain, compositor, visual, _target: target, area })
            }
        };
        create().map_err(describe("建立預覽畫面"))
    }

    /// 把合成好的畫面放大或縮小到 `area`，顯示在視窗上。
    pub fn show(&mut self, gpu: &Gpu, area: Area) -> Result<(), String> {
        let failed = describe("顯示預覽畫面");
        // SAFETY: 改變大小之前，沒有其他人使用 swap chain 的畫面（finish 會解除 render target）。
        unsafe {
            if (area.width, area.height) != (self.area.width, self.area.height) {
                gpu.context().ClearState();
                self.chain
                    .ResizeBuffers(0, area.width, area.height, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0))
                    .map_err(&failed)?;
            }
            let target = gpu.create_target_view(&self.chain.GetBuffer(0).map_err(&failed)?)?;
            gpu.finish(&target, (area.width, area.height), true);
            drop(target);
            self.chain.Present(1, DXGI_PRESENT(0)).ok().map_err(&failed)?;
            if (area.x, area.y) != (self.area.x, self.area.y) {
                self.visual.SetOffsetX2(area.x as f32).map_err(&failed)?;
                self.visual.SetOffsetY2(area.y as f32).map_err(&failed)?;
            }
            self.compositor.Commit().map_err(&failed)?;
        }
        self.area = area;
        Ok(())
    }
}
