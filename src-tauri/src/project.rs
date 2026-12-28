//! 專案檔的讀寫，以及素材在專案檔裡的相對位置。
//! 專案的內容由前端產生（ADR 0002），這裡只處理檔案和路徑。

use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// 專案檔記錄的素材或 LUT 的位置
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLocation {
    pub path: String,
    /// 以專案檔所在的資料夾為基準；素材在不同磁碟時是 None
    pub relative_path: Option<String>,
}

/// 開啟專案時，檔案實際的位置
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLocation {
    /// 找到的檔案；相對位置和絕對位置都找不到時是 None
    pub found: Option<String>,
    /// 相對位置指向的地方。素材遺失時，重新儲存要用它計算相對位置
    pub relative_target: Option<String>,
}

/// 啟動參數裡的專案檔：Windows 雙擊檔案時，把它的完整路徑放在程式名稱後面。
pub fn from_args(args: impl IntoIterator<Item = OsString>) -> Option<PathBuf> {
    let path = PathBuf::from(args.into_iter().nth(1)?);
    // 從命令列啟動時可能是相對於目前資料夾的位置
    Some(std::path::absolute(&path).unwrap_or(path))
}

pub fn read(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("無法讀取檔案（{e}）"))?;
    String::from_utf8(bytes).map_err(|_| "檔案已損壞，或不是專案檔".to_string())
}

/// 先寫到旁邊的暫存檔再取代，寫到一半失敗時原本的專案檔不會壞掉。
pub fn write(path: &Path, contents: &str) -> Result<(), String> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(".tmp");
    let temp = PathBuf::from(temp);
    fs::write(&temp, contents).and_then(|()| fs::rename(&temp, path)).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("無法寫入檔案（{e}）")
    })
}

/// 修改專案檔的檔名，`name` 不含副檔名。回傳新的位置。同資料夾已有同名檔案時不改名。
pub fn rename(path: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    if !is_valid_name(name) {
        return Err("名稱不能是空的，也不能包含 \\ / : * ? \" < > | 或使用系統保留的名稱".to_string());
    }
    let mut file_name = name.to_owned();
    if let Some(extension) = path.extension() {
        file_name.push('.');
        file_name.push_str(&extension.to_string_lossy());
    }
    let target = path.with_file_name(file_name);
    // 只改大小寫時，找到的同名檔案就是它自己
    let same_file = target.to_string_lossy().to_lowercase() == path.to_string_lossy().to_lowercase();
    if !same_file && target.try_exists().map_err(|e| format!("無法重新命名（{e}）"))? {
        return Err(format!("這個資料夾已經有同名的檔案「{name}」"));
    }
    fs::rename(path, &target).map_err(|e| format!("無法重新命名（{e}）"))?;
    Ok(target)
}

/// 能不能當作 Windows 的檔名（不含副檔名）
fn is_valid_name(name: &str) -> bool {
    const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
    // 保留名稱加上副檔名也不能用，例如 CON.txt
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|n| n.chars().count() == 1 && n.chars().all(|c| c.is_ascii_digit() && c != '0'))
    };
    !name.is_empty()
        && !name.chars().any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
        && !RESERVED.contains(&stem.as_str())
        && !numbered("COM")
        && !numbered("LPT")
}

/// `target` 相對於專案檔所在資料夾的位置。在不同磁碟時是 None。
pub fn relative_path(project: &Path, target: &Path) -> Option<String> {
    let base: Vec<Component> = project.parent()?.components().collect();
    let target: Vec<Component> = target.components().collect();
    let common = base.iter().zip(&target).take_while(|(a, b)| same_component(a, b)).count();
    // 磁碟代號（或網路位置）和根目錄都要相同
    let root = target.iter().take_while(|c| matches!(c, Component::Prefix(_) | Component::RootDir)).count();
    if common < root {
        return None;
    }
    let mut relative = PathBuf::new();
    relative.extend(base[common..].iter().map(|_| Component::ParentDir));
    relative.extend(&target[common..]);
    Some(relative.to_string_lossy().into_owned())
}

/// Windows 的路徑不分大小寫
fn same_component(a: &Component, b: &Component) -> bool {
    a.as_os_str().to_string_lossy().to_lowercase() == b.as_os_str().to_string_lossy().to_lowercase()
}

/// 找出素材實際的位置：先找相對位置，再找絕對位置。
pub fn resolve(project: &Path, saved: &SavedLocation) -> ResolvedLocation {
    let relative_target = saved
        .relative_path
        .as_ref()
        .zip(project.parent())
        .map(|(relative, folder)| normalize(&folder.join(relative)));
    let found = relative_target.iter().cloned().chain([PathBuf::from(&saved.path)]).find(|p| p.is_file());
    let to_string = |p: PathBuf| p.to_string_lossy().into_owned();
    ResolvedLocation { found: found.map(to_string), relative_target: relative_target.map(to_string) }
}

/// 消掉路徑裡的 `..`，不讀取硬碟。
fn normalize(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            // 已經在根目錄時，pop 不會改變路徑
            Component::ParentDir => {
                result.pop();
            }
            Component::CurDir => {}
            other => result.push(other),
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn relative(project: &str, target: &str) -> Option<String> {
        relative_path(Path::new(project), Path::new(target))
    }

    fn string(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn the_project_to_open_is_the_first_argument() {
        let args = |list: &[&str]| from_args(list.iter().map(OsString::from).collect::<Vec<_>>());
        assert_eq!(args(&["app.exe"]), None);
        assert_eq!(args(&["app.exe", r"D:\我的 專案\a b.vjson"]), Some(r"D:\我的 專案\a b.vjson".into()));
        assert_eq!(args(&["app.exe", "a.vjson"]), Some(std::env::current_dir().unwrap().join("a.vjson")));
    }

    #[test]
    fn a_saved_project_reads_back_the_same() {
        let dir = TempDir::new("read-back");
        let path = dir.0.join("我的 專案.vjson");
        write(&path, "第一版").unwrap();
        write(&path, "第二版").unwrap();
        assert_eq!(read(&path).unwrap(), "第二版");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1, "不應該留下暫存檔");
    }

    #[test]
    fn failing_to_save_or_read_is_an_error() {
        let dir = TempDir::new("errors");
        assert!(write(&dir.0.join("沒有這個資料夾").join("a.vjson"), "").is_err());
        assert!(read(&dir.0.join("a.vjson")).is_err());
        fs::write(dir.0.join("binary.vjson"), [0xFF, 0xFE, 0x00]).unwrap();
        assert!(read(&dir.0.join("binary.vjson")).is_err());
    }

    #[test]
    fn renaming_changes_the_file_name_and_keeps_the_extension() {
        let dir = TempDir::new("rename");
        let path = dir.file("a.vjson", "內容");
        let renamed = rename(&path, "我的 專案 v1.5").unwrap();
        assert_eq!(renamed, dir.0.join("我的 專案 v1.5.vjson"));
        assert_eq!(read(&renamed).unwrap(), "內容");
        assert!(!path.exists());
    }

    #[test]
    fn renaming_never_replaces_another_file() {
        let dir = TempDir::new("rename-existing");
        let path = dir.file("a.vjson", "原本的");
        let other = dir.file("B.vjson", "另一個");
        assert!(rename(&path, "b").unwrap_err().contains("已經有同名"));
        assert_eq!((read(&path).unwrap(), read(&other).unwrap()), ("原本的".into(), "另一個".into()));
    }

    #[test]
    fn renaming_can_change_only_the_letter_case() {
        let dir = TempDir::new("rename-case");
        let path = dir.file("abc.vjson", "");
        assert_eq!(rename(&path, "abc").unwrap(), path);
        rename(&path, "ABC").unwrap();
        let name = fs::read_dir(&dir.0).unwrap().next().unwrap().unwrap().file_name();
        assert_eq!(name, "ABC.vjson");
    }

    #[test]
    fn renaming_rejects_invalid_names() {
        let dir = TempDir::new("rename-invalid");
        let path = dir.file("a.vjson", "");
        for name in ["", "  ", r"..\b", "a/b", "a:b", "a?", "a*", "a\"b", "<a>", "a|b", "a\nb", "CON", "lpt1.x"] {
            assert!(rename(&path, name).is_err(), "{name:?} 應該被拒絕");
        }
        assert!(path.exists());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn relative_paths_start_from_the_project_folder() {
        assert_eq!(relative(r"D:\專案\a.vjson", r"D:\專案\b.mp4").unwrap(), "b.mp4");
        assert_eq!(relative(r"D:\專案\a.vjson", r"D:\專案\影片\b.mp4").unwrap(), r"影片\b.mp4");
        assert_eq!(relative(r"D:\專案\a.vjson", r"D:\影片\b.mp4").unwrap(), r"..\影片\b.mp4");
        assert_eq!(relative(r"D:\a.vjson", r"d:\影片\b.mp4").unwrap(), r"影片\b.mp4");
    }

    #[test]
    fn there_is_no_relative_path_to_another_drive() {
        assert_eq!(relative(r"D:\專案\a.vjson", r"E:\影片\b.mp4"), None);
        assert_eq!(relative(r"D:\專案\a.vjson", r"\\server\share\b.mp4"), None);
    }

    #[test]
    fn the_relative_path_comes_before_the_absolute_path() {
        let dir = TempDir::new("resolve");
        let project = dir.0.join("專案").join("a.vjson");
        let near = dir.file(r"影片\a.mp4", "");
        let far = dir.file(r"別處\a.mp4", "");
        let saved = SavedLocation { path: string(&far), relative_path: Some(r"..\影片\a.mp4".into()) };

        assert_eq!(resolve(&project, &saved).found, Some(string(&near)));
        fs::remove_file(&near).unwrap();
        assert_eq!(resolve(&project, &saved).found, Some(string(&far)));
        fs::remove_file(&far).unwrap();
        assert_eq!(
            resolve(&project, &saved),
            ResolvedLocation { found: None, relative_target: Some(string(&near)) }
        );
    }

    #[test]
    fn assets_on_another_drive_use_the_absolute_path() {
        let dir = TempDir::new("absolute");
        let asset = dir.file("a.mp4", "");
        let saved = SavedLocation { path: string(&asset), relative_path: None };
        assert_eq!(
            resolve(&dir.0.join("a.vjson"), &saved),
            ResolvedLocation { found: Some(string(&asset)), relative_target: None }
        );
    }

    #[test]
    fn saving_again_keeps_the_relative_path_of_a_missing_asset() {
        // 專案搬到 E 槽後素材不見了，重新儲存時仍要記得它應該在專案旁邊的影片資料夾
        let project = Path::new(r"E:\專案\a.vjson");
        let saved = SavedLocation { path: r"D:\影片\a.mp4".into(), relative_path: Some(r"..\影片\a.mp4".into()) };
        let resolved = resolve(project, &saved);
        assert_eq!(resolved.found, None);
        let target = PathBuf::from(resolved.relative_target.unwrap());
        assert_eq!(relative_path(project, &target), saved.relative_path);
    }

    #[test]
    fn moving_the_project_and_its_assets_together_keeps_them_connected() {
        let dir = TempDir::new("move");
        let asset = dir.file(r"舊\影片\a.mp4", "");
        let relative_path = relative_path(&dir.0.join("舊").join("a.vjson"), &asset);
        let saved = SavedLocation { path: string(&asset), relative_path };
        fs::rename(dir.0.join("舊"), dir.0.join("新")).unwrap();
        assert_eq!(
            resolve(&dir.0.join("新").join("a.vjson"), &saved).found,
            Some(string(&dir.0.join("新").join("影片").join("a.mp4")))
        );
    }
}
