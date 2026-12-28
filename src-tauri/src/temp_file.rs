//! 匯出中的暫存檔：成功時取代目標檔案，其他情況都會被刪掉。

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

pub struct TempFile(PathBuf);

impl TempFile {
    /// 在 `target` 旁邊建立一個不會和現有檔案重複的暫存檔。
    pub fn beside(target: &Path) -> Result<Self, String> {
        let name = target.file_name().ok_or("匯出的位置無效")?.to_string_lossy();
        for number in 0.. {
            let path = target.with_file_name(format!("{name}.{number}.tmp"));
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Ok(Self(path)),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(format!("無法在匯出位置建立檔案（{e}）")),
            }
        }
        unreachable!("一定找得到沒有用過的編號")
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    /// 取代目標檔案。失敗時目標檔案不變。
    pub fn replace(self, target: &Path) -> Result<(), String> {
        fs::rename(&self.0, target).map_err(|e| format!("無法寫入「{}」（{e}）", target.display()))
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        // 已經取代目標檔案時，暫存檔本來就不在了
        let _ = fs::remove_file(&self.0);
    }
}
