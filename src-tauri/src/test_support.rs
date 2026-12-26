//! 測試共用的小工具。

use std::fs;
use std::path::PathBuf;

/// `tests/fixtures/` 底下的測試影片，同時確保 FFmpeg 已初始化。
pub fn fixture(name: &str) -> PathBuf {
    crate::media::init_ffmpeg().expect("FFmpeg 應該能初始化");
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

/// 測試用的暫存資料夾，結束時刪除
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("video_editor-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    /// 建立檔案，回傳它的路徑
    pub fn file(&self, name: &str, contents: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, contents).unwrap();
        path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
