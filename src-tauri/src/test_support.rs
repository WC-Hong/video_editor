//! 測試共用的小工具。

use std::path::PathBuf;

/// `tests/fixtures/` 底下的測試影片，同時確保 FFmpeg 已初始化。
pub fn fixture(name: &str) -> PathBuf {
    crate::media::init_ffmpeg().expect("FFmpeg 應該能初始化");
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}
