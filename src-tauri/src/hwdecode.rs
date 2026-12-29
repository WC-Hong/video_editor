//! 用顯示卡解碼影片。經由 Windows 的 D3D11VA，NVIDIA、Intel 和 AMD 都能用。

use ffmpeg_next as ffmpeg;
use ffmpeg::format::Pixel;
use ffmpeg::{codec, ffi, frame};
use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::ptr::null_mut;
use std::sync::OnceLock;
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D};
use windows::core::Interface;

const DEVICE: ffi::AVHWDeviceType = ffi::AVHWDeviceType::AV_HWDEVICE_TYPE_D3D11VA;
const HARDWARE: ffi::AVPixelFormat = ffi::AVPixelFormat::AV_PIX_FMT_D3D11;
/// 比這個小的影片用 CPU 解碼就很快，不值得花時間啟動顯示卡
const MIN_PIXELS: u32 = 1280 * 720 + 1;
/// 最多先解碼幾幀放在顯示卡裡
pub const MAX_READ_AHEAD: usize = 8;
/// 解碼器自己需要的以外，還會同時留著幾幀：先解碼的、目前的、下一幀和正在解碼的
const EXTRA_FRAMES: i32 = MAX_READ_AHEAD as i32 + 4;

/// FFmpeg 用來解碼的顯示卡裝置
pub struct Device(*mut ffi::AVBufferRef);

// SAFETY: 建立後不會改變，只用來增加參考；FFmpeg 的裝置可以在多個執行緒使用。
unsafe impl Send for Device {}
unsafe impl Sync for Device {}

impl Clone for Device {
    fn clone(&self) -> Self {
        // SAFETY: 指向有效的裝置；記憶體不足時是 null，釋放和建立解碼器時都會處理。
        Self(unsafe { ffi::av_buffer_ref(self.0) })
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        // SAFETY: 擁有這個參考，只釋放一次；解碼器有自己的參考。
        unsafe { ffi::av_buffer_unref(&mut self.0) };
    }
}

/// libavutil/hwcontext_d3d11va.h 的 AVD3D11VADeviceContext 開頭的欄位，後面的不用設定
#[repr(C)]
struct D3d11DeviceContext {
    device: *mut c_void,
}

impl Device {
    /// 縮圖用的裝置，整個程式共用一個。沒有可用的顯示卡時是 None
    pub fn shared() -> Option<&'static Self> {
        static SHARED: OnceLock<Option<Device>> = OnceLock::new();
        SHARED
            .get_or_init(|| {
                let mut device = null_mut();
                // SAFETY: device 是有效的輸出參數。
                let result =
                    unsafe { ffi::av_hwdevice_ctx_create(&mut device, DEVICE, std::ptr::null(), null_mut(), 0) };
                if result < 0 {
                    eprintln!("沒有可以解碼的顯示卡，改用 CPU（{}）", ffmpeg::Error::from(result));
                    return None;
                }
                Some(Device(device))
            })
            .as_ref()
    }

    /// 和合成使用同一個裝置，解碼的畫面才能直接使用。
    pub fn from_d3d11(device: &ID3D11Device) -> Result<Self, String> {
        // SAFETY: 配置出來的 AVHWDeviceContext 的 hwctx 是 AVD3D11VADeviceContext；
        // FFmpeg 會釋放一次 device，所以把一個參考的擁有權交給它。失敗時由 Drop 釋放。
        unsafe {
            let this = Self(ffi::av_hwdevice_ctx_alloc(DEVICE));
            let buffer = this.0.as_ref().ok_or("記憶體不足")?;
            let context = buffer.data.cast::<ffi::AVHWDeviceContext>();
            (*(*context).hwctx.cast::<D3d11DeviceContext>()).device = device.clone().into_raw();
            match ffi::av_hwdevice_ctx_init(this.0) {
                e if e < 0 => Err(ffmpeg::Error::from(e).to_string()),
                _ => Ok(this),
            }
        }
    }
}

/// 建立用顯示卡解碼的解碼器；影片太小、編碼不支援或沒有顯示卡時是 None。
/// 打開後仍可能不支援這支影片，這時解出來的不是顯示卡裡的畫面，見 `is_hardware`。
pub fn open(parameters: codec::Parameters, device: &Device) -> Option<codec::decoder::Video> {
    let codec = match parameters.id() {
        // 預設的 libdav1d 只用 CPU
        codec::Id::AV1 => codec::decoder::find_by_name("av1"),
        id => codec::decoder::find(id),
    }?;
    let mut context = codec::context::Context::from_parameters(parameters).ok()?;
    // SAFETY: context 是有效、還沒打開的 AVCodecContext。
    unsafe {
        let raw = context.as_mut_ptr();
        if ((*raw).width * (*raw).height) < MIN_PIXELS as i32 || !supports(&codec) {
            return None;
        }
        (*raw).hw_device_ctx = ffi::av_buffer_ref(device.0);
        (*raw).get_format = Some(choose_format);
        (*raw).extra_hw_frames = EXTRA_FRAMES;
    }
    // 解碼的是顯示卡，多執行緒只會多佔記憶體
    context.set_threading(codec::threading::Config { kind: codec::threading::Type::None, count: 1 });
    context.decoder().open_as(codec).ok()?.video().ok()
}

fn supports(codec: &ffmpeg::Codec) -> bool {
    (0..)
        // SAFETY: codec 有效；超過最後一個時回傳 null。
        .map_while(|i| unsafe { ffi::avcodec_get_hw_config(codec.as_ptr(), i).as_ref() })
        .any(|c| c.device_type == DEVICE && c.methods & ffi::AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX as i32 != 0)
}

/// 優先選顯示卡的格式。沒有列出來代表顯示卡不支援這支影片，用預設的方式選。
unsafe extern "C" fn choose_format(
    context: *mut ffi::AVCodecContext,
    formats: *const ffi::AVPixelFormat,
) -> ffi::AVPixelFormat {
    // SAFETY: FFmpeg 給的清單以 AV_PIX_FMT_NONE 結尾。
    unsafe {
        let mut format = formats;
        while *format != ffi::AVPixelFormat::AV_PIX_FMT_NONE {
            if *format == HARDWARE {
                return HARDWARE;
            }
            format = format.add(1);
        }
        ffi::avcodec_default_get_format(context, formats)
    }
}

/// 畫面在顯示卡裡，要在記憶體使用時得先 `download`
pub fn is_hardware(frame: &frame::Video) -> bool {
    frame.format() == Pixel::from(HARDWARE)
}

/// 顯示卡裡的畫面：它所在的材質陣列，以及是第幾個。只在 `frame` 存在時有效。
pub fn texture(frame: &frame::Video) -> Result<(ManuallyDrop<ID3D11Texture2D>, u32), String> {
    assert!(is_hardware(frame));
    // SAFETY: D3D11 格式的 data[0] 是 ID3D11Texture2D，data[1] 是編號。沒有增加參考，所以也不能釋放。
    unsafe {
        let data = (*frame.as_ptr()).data;
        if data[0].is_null() {
            return Err("顯示卡沒有給畫面".to_string());
        }
        Ok((ManuallyDrop::new(ID3D11Texture2D::from_raw(data[0].cast())), data[1] as usize as u32))
    }
}

/// 記憶體裡的畫面；還在顯示卡裡時才複製，已經在記憶體時共用同一份。
pub fn to_memory(source: &frame::Video) -> Result<frame::Video, String> {
    if is_hardware(source) {
        return download(source);
    }
    // frame::Video 的 clone 會複製所有像素
    let mut out = frame::Video::empty();
    // SAFETY: source 是有效的 AVFrame，out 是空的；像素由兩邊的參考計數管理。
    match unsafe { ffi::av_frame_ref(out.as_mut_ptr(), source.as_ptr()) } {
        e if e < 0 => Err(format!("無法取得畫面（{}）", ffmpeg::Error::from(e))),
        _ => Ok(out),
    }
}

/// 把畫面從顯示卡複製到記憶體，保留色彩資訊。
pub fn download(source: &frame::Video) -> Result<frame::Video, String> {
    let mut out = frame::Video::empty();
    // SAFETY: 兩邊都是有效的 AVFrame；out 是空的，由 FFmpeg 配置。
    let result = unsafe {
        match ffi::av_hwframe_transfer_data(out.as_mut_ptr(), source.as_ptr(), 0) {
            e if e < 0 => e,
            _ => ffi::av_frame_copy_props(out.as_mut_ptr(), source.as_ptr()),
        }
    };
    if result < 0 {
        return Err(format!("無法從顯示卡取得畫面（{}）", ffmpeg::Error::from(result)));
    }
    Ok(out)
}
