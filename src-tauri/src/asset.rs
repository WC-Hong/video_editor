//! 讀取素材：時長、原始寬高，以及任意時間點的縮圖。

use serde::Serialize;
use crate::image::RgbaImage;
use crate::video::VideoSource;
use std::path::Path;

/// 素材資訊，回傳給前端。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetInfo {
    pub path: String,
    /// 秒
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
}

pub fn probe_asset(path: &Path) -> Result<AssetInfo, String> {
    let source = VideoSource::open(path)?;
    Ok(AssetInfo {
        path: path.to_string_lossy().into_owned(),
        duration: source.duration(),
        width: source.width(),
        height: source.height(),
        has_audio: source.has_audio(),
    })
}

/// 產生素材的縮圖，高度固定、寬度依原始比例。
pub struct Thumbnailer {
    source: VideoSource,
    width: u32,
    height: u32,
}

impl Thumbnailer {
    pub fn open(path: &Path, height: u32) -> Result<Self, String> {
        let source = VideoSource::open(path)?;
        let (w, h) = (source.width().max(1), source.height().max(1));
        let width = ((u64::from(w) * u64::from(height) + u64::from(h) / 2) / u64::from(h)).max(1) as u32;
        Ok(Self { source, width, height })
    }

    /// 時間點 `time`（秒）的縮圖
    pub fn at(&mut self, time: f64) -> Result<RgbaImage, String> {
        self.source.rgba_at(time, self.width, self.height)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::fixture;

    #[test]
    fn reads_duration_and_size_of_a_video() {
        let info = probe_asset(&fixture("red_64x36_2s.mp4")).unwrap();
        assert!((info.duration - 2.0).abs() < 0.05, "時長 {}", info.duration);
        assert_eq!((info.width, info.height), (64, 36));
    }

    #[test]
    fn reports_whether_a_video_has_audio() {
        assert!(probe_asset(&fixture("tone_440_64x36_2s.mp4")).unwrap().has_audio);
        assert!(!probe_asset(&fixture("red_64x36_2s.mp4")).unwrap().has_audio);
    }

    #[test]
    fn thumbnails_keep_aspect_ratio_and_show_the_frame() {
        let mut thumbnailer = Thumbnailer::open(&fixture("red_64x36_2s.mp4"), 90).unwrap();
        for time in [0.0, 1.5] {
            let thumb = thumbnailer.at(time).unwrap();
            assert_eq!((thumb.width, thumb.height), (160, 90));
            let [r, g, b, _] = thumb.pixel(80, 45);
            assert!(r > 200 && g < 60 && b < 60, "應該是紅色，實際 ({r},{g},{b})");
        }
    }

    #[test]
    fn thumbnails_show_the_frame_at_each_time() {
        // 前 1 秒紅色、後 1 秒藍色
        let mut thumbnailer = Thumbnailer::open(&fixture("red_then_blue_64x36_2s.mp4"), 36).unwrap();
        for t in [0.0, 0.5, 1.2, 1.9, 0.3, 1.5] {
            let [r, _, b, _] = thumbnailer.at(t).unwrap().pixel(32, 18);
            let is_red = r > 200 && b < 60;
            let is_blue = b > 200 && r < 60;
            if t < 1.0 {
                assert!(is_red, "{t} 秒應該是紅色，實際 ({r},_,{b})");
            } else {
                assert!(is_blue, "{t} 秒應該是藍色，實際 ({r},_,{b})");
            }
        }
    }

    #[test]
    fn rejects_files_that_are_not_videos() {
        for name in ["not_video.txt", "still.png", "does_not_exist.mp4"] {
            assert!(probe_asset(&fixture(name)).is_err(), "{name} 應該被拒絕");
        }
    }
}
