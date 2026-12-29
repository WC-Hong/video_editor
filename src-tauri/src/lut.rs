//! 用 FFmpeg 的 `lut3d` 濾鏡讀取 `.cube`，再交給顯示卡套用。

use crate::gpu::{Gpu, LutTexture};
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

/// LUT 的內容：每邊 `size` 格的 RGBA16，紅色變化最快，藍色最慢。
pub struct LutTable {
    pub size: u32,
    pub values: Vec<u16>,
}

/// 讀不到檔案裡的格數時使用
const DEFAULT_SIZE: u32 = 65;
/// FFmpeg 支援的格數
const SIZES: std::ops::RangeInclusive<u32> = 2..=256;

/// 讀取 LUT。讓 `lut3d` 處理每一格的顏色，解析的規則才會和 FFmpeg 完全相同。
pub fn load(path: &str) -> Result<LutTable, String> {
    let contents = std::fs::read(path).map_err(|e| format!("{path}：無法讀取 LUT（{e}）"))?;
    // 和檔案的格數相同時，得到的就是檔案裡的數值
    let size = String::from_utf8_lossy(&contents)
        .lines()
        .find_map(|line| line.trim().strip_prefix("LUT_3D_SIZE")?.trim().parse().ok())
        .filter(|size| SIZES.contains(size))
        .unwrap_or(DEFAULT_SIZE);
    // 每一列是一個綠色的數值；列裡面紅色變化最快，再來是藍色
    let (width, height) = (size * size, size);
    let level = |i: u32| (f64::from(i) / f64::from(size - 1) * 65535.0).round() as u16;
    let mut grid = frame::Video::new(DEEP_RGB, width, height);
    for plane in 0..3 {
        let stride = grid.stride(plane);
        for (green, row) in grid.data_mut(plane).chunks_mut(stride).take(height as usize).enumerate() {
            for (x, out) in row.chunks_exact_mut(2).take(width as usize).enumerate() {
                let (red, blue) = (x as u32 % size, x as u32 / size);
                let index = [green as u32, blue, red][plane];
                out.copy_from_slice(&level(index).to_le_bytes());
            }
        }
    }
    let mapped = LutFilter::new(path, width, height)?.apply(&grid)?;
    let read = |plane: usize, x: u32, y: u32| {
        let at = y as usize * mapped.stride(plane) + x as usize * 2;
        u16::from_le_bytes([mapped.data(plane)[at], mapped.data(plane)[at + 1]])
    };
    let mut values = Vec::with_capacity((size * size * size * 4) as usize);
    for blue in 0..size {
        for green in 0..size {
            for red in 0..size {
                let x = blue * size + red;
                values.extend([read(2, x, green), read(0, x, green), read(1, x, green), u16::MAX]);
            }
        }
    }
    Ok(LutTable { size, values })
}

/// 依路徑快取的 LUT，不用每一幀都重新讀取檔案。
#[derive(Default)]
pub struct LutCache {
    textures: HashMap<String, LutTexture>,
}

impl LutCache {
    /// 釋放不再使用的 LUT。
    pub fn retain(&mut self, used: &HashSet<&str>) {
        self.textures.retain(|path, _| used.contains(path.as_str()));
    }

    /// 不記住失敗，檔案放回來後就恢復正常。
    pub fn get(&mut self, gpu: &Gpu, path: &str) -> Result<&LutTexture, String> {
        if !self.textures.contains_key(path) {
            self.textures.insert(path.to_owned(), gpu.create_lut(&load(path)?)?);
        }
        Ok(&self.textures[path])
    }
}

/// 固定尺寸的濾鏡：buffer → lut3d → buffersink
struct LutFilter {
    graph: filter::Graph,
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
        Ok(Self { graph })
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
