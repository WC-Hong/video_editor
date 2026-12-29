//! 放在程式的快取資料夾裡的檔案。

use crate::temp_file::TempFile;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 這段時間內不重複記錄使用的時間，播放時才不會一直寫入硬碟
const TOUCH_INTERVAL: Duration = Duration::from_secs(60);

/// 有總量上限的資料夾，超過時刪除最久沒有使用的檔案。讀寫失敗時當作沒有快取。
pub struct DiskCache {
    dir: PathBuf,
    /// 最多幾個 byte
    limit: u64,
    /// 目前的總量；第一次寫入時才計算
    total: Mutex<Option<u64>>,
}

impl DiskCache {
    pub fn new(dir: PathBuf, limit: u64) -> Self {
        Self { dir, limit, total: Mutex::new(None) }
    }

    pub fn get(&self, name: &str) -> Option<Vec<u8>> {
        let path = self.dir.join(name);
        let data = fs::read(&path).ok()?;
        touch(&path);
        Some(data)
    }

    pub fn put(&self, name: &str, data: &[u8]) {
        if let Err(message) = self.write(name, data) {
            eprintln!("無法寫入快取：{message}");
        }
    }

    fn write(&self, name: &str, data: &[u8]) -> Result<(), String> {
        let mut total = self.total.lock().unwrap_or_else(|e| e.into_inner());
        let used = match *total {
            Some(used) => used,
            None => {
                fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
                self.remove_leftovers();
                self.files().iter().map(|(_, size, _)| size).sum()
            }
        };
        let target = self.dir.join(name);
        let replaced = fs::metadata(&target).map_or(0, |m| m.len());
        // 先寫到暫存檔，不會讀到寫到一半的內容
        let temp = TempFile::beside(&target)?;
        fs::write(temp.path(), data).map_err(|e| e.to_string())?;
        temp.replace(&target)?;
        let used = used - replaced.min(used) + data.len() as u64;
        *total = Some(if used > self.limit { self.remove_oldest() } else { used });
        Ok(())
    }

    /// 上次沒有正常結束而留下的暫存檔
    fn remove_leftovers(&self) {
        for entry in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            if entry.path().extension().is_some_and(|e| e == "tmp") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    /// 每個檔案的位置、大小和最後一次使用的時間
    fn files(&self) -> Vec<(PathBuf, u64, SystemTime)> {
        let entries = fs::read_dir(&self.dir).into_iter().flatten().flatten();
        entries
            .filter_map(|entry| {
                let metadata = entry.metadata().ok().filter(|m| m.is_file())?;
                Some((entry.path(), metadata.len(), metadata.modified().ok()?))
            })
            .collect()
    }

    /// 刪到剩上限的九成，才不用每次寫入都整理。回傳剩下的總量
    fn remove_oldest(&self) -> u64 {
        let mut files = self.files();
        files.sort_by_key(|(_, _, used)| *used);
        let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
        for (path, size, _) in files {
            if total <= self.limit / 10 * 9 {
                break;
            }
            if fs::remove_file(path).is_ok() {
                total -= size;
            }
        }
        total
    }
}

/// 代表一個素材目前的內容，可以放在檔名裡：路徑、大小或修改時間不同時就不同。讀不到檔案時是 None
pub fn asset_key(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    // Windows 的路徑不分大小寫
    let text = format!("{}|{}|{modified}", path.to_string_lossy().to_lowercase(), metadata.len());
    // FNV-1a。標準函式庫的 hash 不保證每個版本都相同，不能存進硬碟
    let hash = text.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    Some(format!("{hash:016x}"))
}

/// 記錄檔案剛剛使用過，清理時依最後一次使用的時間決定刪除哪些。
pub fn touch(path: &Path) {
    let used = fs::metadata(path).and_then(|m| m.modified());
    if used.is_ok_and(|used| used.elapsed().is_ok_and(|age| age < TOUCH_INTERVAL)) {
        return;
    }
    // 正在被別人使用時可能失敗，只影響清理的順序
    let _ = fs::File::options().write(true).open(path).and_then(|f| f.set_modified(SystemTime::now()));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    /// 檔案最後一次使用是幾分鐘前
    fn used_minutes_ago(dir: &TempDir, name: &str, minutes: u64) {
        let time = SystemTime::now() - Duration::from_secs(minutes * 60);
        fs::File::options().write(true).open(dir.0.join(name)).unwrap().set_modified(time).unwrap();
    }

    #[test]
    fn the_least_recently_used_files_are_removed_first() {
        let dir = TempDir::new("cache-limit");
        let cache = DiskCache::new(dir.0.clone(), 1000);
        for (name, minutes) in [("a", 40), ("b", 30), ("c", 20), ("d", 10)] {
            cache.put(name, &[1; 250]);
            used_minutes_ago(&dir, name, minutes);
        }
        // 讀取也算使用，所以最舊的變成 b
        assert_eq!(cache.get("a"), Some(vec![1; 250]));
        cache.put("e", &[2; 250]);
        let kept = ["a", "b", "c", "d", "e"].map(|name| cache.get(name).is_some());
        assert_eq!(kept, [true, false, false, true, true]);
    }

    #[test]
    fn files_from_before_a_restart_count_and_leftovers_are_removed() {
        let dir = TempDir::new("cache-restart");
        DiskCache::new(dir.0.clone(), 1000).put("old", &[1; 800]);
        used_minutes_ago(&dir, "old", 10);
        let leftover = dir.file("x.0.tmp", "寫到一半");
        let cache = DiskCache::new(dir.0.clone(), 1000);
        assert_eq!(cache.get("missing"), None);
        cache.put("new", &[2; 300]);
        assert_eq!((cache.get("old"), cache.get("new")), (None, Some(vec![2; 300])));
        assert!(!leftover.exists());
    }

    #[test]
    fn the_key_changes_only_with_the_path_and_the_content() {
        let dir = TempDir::new("cache-key");
        let (a, b) = (dir.file("a.mp4", "x"), dir.file("b.mp4", "x"));
        let key = asset_key(&a).unwrap();
        assert_eq!(asset_key(&PathBuf::from(a.to_string_lossy().to_uppercase())), Some(key.clone()));
        assert_ne!(asset_key(&b).unwrap(), key);
        fs::write(&a, "xy").unwrap();
        assert_ne!(asset_key(&a).unwrap(), key);
        assert_eq!(asset_key(&dir.0.join("missing")), None);
    }
}
