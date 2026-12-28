//! 用顯示卡解碼影片。經由 Windows 的 D3D11VA，NVIDIA、Intel 和 AMD 都能用。

use ffmpeg_next as ffmpeg;
use ffmpeg::format::Pixel;
use ffmpeg::{codec, ffi, frame};
use std::ptr::null_mut;
use std::sync::OnceLock;

const DEVICE: ffi::AVHWDeviceType = ffi::AVHWDeviceType::AV_HWDEVICE_TYPE_D3D11VA;
const HARDWARE: ffi::AVPixelFormat = ffi::AVPixelFormat::AV_PIX_FMT_D3D11;
/// 比這個小的影片用 CPU 解碼就很快，不值得花時間啟動顯示卡
const MIN_PIXELS: u32 = 1280 * 720 + 1;
/// 最多先解碼幾幀放在顯示卡裡
pub const MAX_READ_AHEAD: usize = 8;
/// 解碼器自己需要的以外，還會同時留著幾幀：先解碼的、目前的、下一幀和正在解碼的
const EXTRA_FRAMES: i32 = MAX_READ_AHEAD as i32 + 4;

/// 顯示卡的裝置，整個程式共用一個。
struct Device(*mut ffi::AVBufferRef);

// SAFETY: 建立後不會改變，只用來增加參考；FFmpeg 的裝置可以在多個執行緒使用。
unsafe impl Send for Device {}
unsafe impl Sync for Device {}

/// 沒有可用的顯示卡時是 None
fn device() -> Option<&'static Device> {
    static SHARED: OnceLock<Option<Device>> = OnceLock::new();
    SHARED
        .get_or_init(|| {
            let mut device = null_mut();
            // SAFETY: device 是有效的輸出參數；整個程式執行期間都不釋放。
            let result = unsafe { ffi::av_hwdevice_ctx_create(&mut device, DEVICE, std::ptr::null(), null_mut(), 0) };
            if result < 0 {
                eprintln!("沒有可以解碼的顯示卡，改用 CPU（{}）", ffmpeg::Error::from(result));
                return None;
            }
            Some(Device(device))
        })
        .as_ref()
}

/// 建立用顯示卡解碼的解碼器；影片太小、編碼不支援或沒有顯示卡時是 None。
/// 打開後仍可能不支援這支影片，這時解出來的不是顯示卡裡的畫面，見 `is_hardware`。
pub fn open(parameters: codec::Parameters) -> Option<codec::decoder::Video> {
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
        (*raw).hw_device_ctx = ffi::av_buffer_ref(device()?.0);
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

/// 畫面還在顯示卡裡，要先 `download` 才能使用
pub fn is_hardware(frame: &frame::Video) -> bool {
    frame.format() == Pixel::from(HARDWARE)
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
