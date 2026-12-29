//! 修改編碼好的 HEVC 裡的標頭，畫面內容不變。
//!
//! libkvazaar 的寬高必須是 8 的倍數，也不會寫入完整的色彩資訊。
//! 所以先把畫面補大再編碼，再用 FFmpeg 的 hevc_metadata 標示要裁掉的部分和 BT.709。

use ffmpeg_next as ffmpeg;
use ffmpeg::codec::packet::Mut;
use ffmpeg::{Packet, Rational, ffi};
use std::ffi::{CStr, CString};
use std::ptr::null_mut;

pub struct HevcMetadata(*mut ffi::AVBSFContext);

// SAFETY: context 只屬於這個值，FFmpeg 允許在不同執行緒使用，只要不是同時。
unsafe impl Send for HevcMetadata {}

impl HevcMetadata {
    /// 右邊和下面要裁掉 `crop` 個像素。`encoder` 是已經打開的編碼器。
    pub fn new(
        encoder: &ffmpeg::codec::Context,
        time_base: Rational,
        (right, bottom): (u32, u32),
    ) -> Result<Self, ffmpeg::Error> {
        // SAFETY: 每一步都檢查回傳值；失敗時由 Drop 釋放。
        unsafe {
            let filter = ffi::av_bsf_get_by_name(c"hevc_metadata".as_ptr());
            if filter.is_null() {
                return Err(ffmpeg::Error::BsfNotFound);
            }
            let mut context = null_mut();
            check(ffi::av_bsf_alloc(filter, &mut context))?;
            let this = Self(context);
            check(ffi::avcodec_parameters_from_context((*context).par_in, encoder.as_ptr()))?;
            (*context).time_base_in = time_base.into();
            // 1 是 BT.709
            this.set(c"colour_primaries", "1")?;
            this.set(c"transfer_characteristics", "1")?;
            this.set(c"matrix_coefficients", "1")?;
            this.set(c"video_full_range_flag", "0")?;
            this.set(c"crop_right", &right.to_string())?;
            this.set(c"crop_bottom", &bottom.to_string())?;
            check(ffi::av_bsf_init(context))?;
            Ok(this)
        }
    }

    fn set(&self, key: &CStr, value: &str) -> Result<(), ffmpeg::Error> {
        let value = CString::new(value).map_err(|_| ffmpeg::Error::InvalidData)?;
        // SAFETY: context 有效，字串在呼叫期間有效。
        check(unsafe { ffi::av_opt_set((*self.0).priv_data, key.as_ptr(), value.as_ptr(), 0) })
    }

    /// 把修改後的標頭放進影片檔的串流。
    pub fn copy_header(&self, stream: &mut ffmpeg::format::stream::StreamMut<'_>) -> Result<(), ffmpeg::Error> {
        // SAFETY: 兩邊的 AVCodecParameters 都有效；只換掉 extradata，由 FFmpeg 配置和釋放。
        unsafe {
            let out = (*self.0).par_out;
            let target = (*stream.as_mut_ptr()).codecpar;
            let (width, height, tag) = ((*target).width, (*target).height, (*target).codec_tag);
            check(ffi::avcodec_parameters_copy(target, out))?;
            (*target).width = width;
            (*target).height = height;
            (*target).codec_tag = tag;
        }
        Ok(())
    }

    /// 修改一個封包。這個 filter 每收到一個封包就產生一個。
    pub fn apply(&mut self, packet: &mut Packet) -> Result<(), ffmpeg::Error> {
        // SAFETY: context 和 packet 都有效；send 會拿走 packet 的內容，receive 再放回來。
        unsafe {
            check(ffi::av_bsf_send_packet(self.0, packet.as_mut_ptr()))?;
            check(ffi::av_bsf_receive_packet(self.0, packet.as_mut_ptr()))
        }
    }
}

impl Drop for HevcMetadata {
    fn drop(&mut self) {
        // SAFETY: context 由 av_bsf_alloc 配置，只在這裡釋放一次。
        unsafe { ffi::av_bsf_free(&mut self.0) }
    }
}

fn check(code: i32) -> Result<(), ffmpeg::Error> {
    if code < 0 { Err(ffmpeg::Error::from(code)) } else { Ok(()) }
}
