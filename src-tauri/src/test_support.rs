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

/// 左聲道裡某個頻率的振幅。`samples` 是 48 kHz 交錯的雙聲道。
pub fn amplitude(samples: &[f32], frequency: f64) -> f64 {
    let n = samples.len() / 2;
    let (mut re, mut im) = (0.0, 0.0);
    for (i, frame) in samples.chunks(2).enumerate() {
        let phase = std::f64::consts::TAU * frequency * i as f64 / 48_000.0;
        re += f64::from(frame[0]) * phase.cos();
        im += f64::from(frame[0]) * phase.sin();
    }
    2.0 * re.hypot(im) / n as f64
}

/// 把顏色反轉的 LUT
pub const INVERT_CUBE: &str = "TITLE \"invert\"\nLUT_3D_SIZE 2\n\
    1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n";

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
