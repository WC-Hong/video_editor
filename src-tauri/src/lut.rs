//! 用 FFmpeg 的 `lut3d` 濾鏡讀取和套用 `.cube`。

use crate::scale::DEEP_RGB;
use ffmpeg_next as ffmpeg;
use ffmpeg::{ffi, filter, frame};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::ffi::CString;
use std::path::Path;

/// 一個 LUT 檔案能不能使用
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LutStatus {
    Ok,
    Missing,
    /// 檔案存在，但不是可以讀取的 `.cube`
    Unreadable,
}

/// 檢查 LUT：實際用 `lut3d` 讀取一次。
pub fn check(path: &str) -> LutStatus {
    if !Path::new(path).is_file() {
        return LutStatus::Missing;
    }
    let is_cube = Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("cube"));
    match LutFilter::new(path, 16, 16) {
        Ok(_) if is_cube => LutStatus::Ok,
        _ => LutStatus::Unreadable,
    }
}

/// 依路徑快取的 LUT，不用每一幀都重新讀取檔案。
#[derive(Default)]
pub struct LutCache {
    filters: HashMap<String, LutFilter>,
}

impl LutCache {
    /// 釋放不再使用的 LUT。
    pub fn retain(&mut self, used: &HashSet<&str>) {
        self.filters.retain(|path, _| used.contains(path.as_str()));
    }

    /// 回傳套用 LUT 後的畫面，`source` 不變。不記住失敗，檔案放回來後就恢復正常。
    pub fn apply(&mut self, path: &str, source: &frame::Video) -> Result<frame::Video, String> {
        let size = (source.width(), source.height());
        if self.filters.get(path).is_none_or(|f| f.size != size) {
            self.filters.insert(path.to_owned(), LutFilter::new(path, size.0, size.1)?);
        }
        self.filters.get_mut(path).unwrap().apply(source)
    }
}

/// 固定尺寸的濾鏡：buffer → lut3d → buffersink
struct LutFilter {
    graph: filter::Graph,
    size: (u32, u32),
}

impl LutFilter {
    fn new(path: &str, width: u32, height: u32) -> Result<Self, String> {
        let failed = |e: ffmpeg::Error| format!("{path}：無法讀取 LUT（{e}）");
        let mut graph = filter::Graph::new();
        let format = DEEP_RGB.descriptor().map_or("", |d| d.name());
        let args = format!(
            "video_size={width}x{height}:pix_fmt={format}:time_base=1/1:pixel_aspect=1/1:colorspace=gbr:range=pc"
        );
        let mut input = graph.add(&find_filter("buffer")?, "in", &args).map_err(failed)?;
        let mut output = graph.add(&find_filter("buffersink")?, "out", "").map_err(failed)?;

        // 路徑直接設定成選項，不放進濾鏡字串裡，冒號、反斜線和引號才不用跳脫
        let file = CString::new(path).map_err(|_| "LUT 的路徑無效".to_string())?;
        // SAFETY: graph 擁有建立出來的濾鏡；字串在呼叫期間都有效。
        let mut lut = unsafe {
            let context = ffi::avfilter_graph_alloc_filter(graph.as_mut_ptr(), find_filter("lut3d")?.as_ptr(), c"lut".as_ptr());
            if context.is_null() {
                return Err("無法建立 LUT 濾鏡".to_string());
            }
            let set = ffi::av_opt_set(context.cast(), c"file".as_ptr(), file.as_ptr(), ffi::AV_OPT_SEARCH_CHILDREN);
            let result = if set < 0 { set } else { ffi::avfilter_init_str(context, std::ptr::null()) };
            if result < 0 {
                return Err(failed(ffmpeg::Error::from(result)));
            }
            filter::Context::wrap(context)
        };
        input.link(0, &mut lut, 0);
        lut.link(0, &mut output, 0);
        graph.validate().map_err(failed)?;
        Ok(Self { graph, size: (width, height) })
    }

    fn apply(&mut self, source: &frame::Video) -> Result<frame::Video, String> {
        let failed = |e: ffmpeg::Error| format!("套用 LUT 失敗（{e}）");
        let missing = || failed(ffmpeg::Error::FilterNotFound);
        self.graph.get("in").ok_or_else(missing)?.source().add(source).map_err(failed)?;
        let mut out = frame::Video::empty();
        self.graph.get("out").ok_or_else(missing)?.sink().frame(&mut out).map_err(failed)?;
        Ok(out)
    }
}

fn find_filter(name: &str) -> Result<filter::Filter, String> {
    filter::find(name).ok_or_else(|| format!("找不到 FFmpeg 的 {name} 濾鏡"))
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{INVERT_CUBE, TempDir, fixture};

    #[test]
    fn checks_whether_a_lut_can_be_used() {
        crate::media::init_ffmpeg().unwrap();
        let dir = TempDir::new("lut-check");
        let status = |path: &Path| check(&path.to_string_lossy());
        assert_eq!(status(&dir.file("a.cube", INVERT_CUBE)), LutStatus::Ok);
        assert_eq!(status(&dir.file("大寫 A.CUBE", INVERT_CUBE)), LutStatus::Ok);
        assert_eq!(status(&dir.0.join("nope.cube")), LutStatus::Missing);
        assert_eq!(status(&dir.0), LutStatus::Missing);
        assert_eq!(status(&dir.file("empty.cube", "")), LutStatus::Unreadable);
        assert_eq!(status(&dir.file("garbage.cube", "這不是 LUT")), LutStatus::Unreadable);
        assert_eq!(status(&dir.file("truncated.cube", "LUT_3D_SIZE 2\n0 0 0\n1 1 1\n")), LutStatus::Unreadable);
        assert_eq!(status(&fixture("not_video.txt")), LutStatus::Unreadable);
    }
}
