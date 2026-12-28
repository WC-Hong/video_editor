//! 放在程式的快取資料夾裡的檔案。

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 這段時間內不重複記錄使用的時間，播放時才不會一直寫入硬碟
const TOUCH_INTERVAL: Duration = Duration::from_secs(60);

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
