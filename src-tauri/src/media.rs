//! FFmpeg 相關功能。

/// 初始化 FFmpeg，回傳實際載入的 libavformat 主版本號。
/// 在任何其他 FFmpeg 呼叫之前都要先呼叫這個函式（見 build.rs 的 delay-load）。
pub fn init_ffmpeg() -> Result<u32, String> {
    dll_search::add_ffmpeg_dll_directory();
    dll_search::ensure_ffmpeg_dlls_loadable()?;
    ffmpeg_next::init().map_err(|e| format!("FFmpeg 初始化失敗：{e}"))?;
    Ok(ffmpeg_next::format::version() >> 16)
}

#[cfg(windows)]
mod dll_search {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetDllDirectoryW(path: *const u16) -> i32;
        fn LoadLibraryW(name: *const u16) -> *mut core::ffi::c_void;
    }

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain([0]).collect()
    }

    /// 開發模式和測試時，FFmpeg DLL 在專案的 `third-party/` 裡。
    /// Windows 會先找 exe 所在的資料夾，所以 exe 旁邊有 DLL 時會優先用那一份；
    /// 這個路徑不存在也沒關係。安裝程式會把 DLL 放在 exe 旁邊（`tauri.conf.json` 的 `bundle.resources`）。
    pub fn add_ffmpeg_dll_directory() {
        let bin = std::path::Path::new(env!("FFMPEG_DIR")).join("bin");
        if !bin.is_dir() {
            return;
        }
        let wide = to_wide(bin.as_os_str());
        // SAFETY: wide 是以 0 結尾的 UTF-16 字串，在呼叫期間都有效。
        unsafe {
            SetDllDirectoryW(wide.as_ptr());
        }
    }

    /// delay-load 找不到 DLL 時會直接崩潰，所以先自己載入一次，找不到就回傳錯誤。
    pub fn ensure_ffmpeg_dlls_loadable() -> Result<(), String> {
        let Some(dlls) = option_env!("FFMPEG_DLLS") else {
            return Ok(());
        };
        for dll in dlls.split(';').filter(|d| !d.is_empty()) {
            let wide = to_wide(OsStr::new(dll));
            // SAFETY: wide 是以 0 結尾的 UTF-16 字串；載入的 DLL 之後本來就會被 FFmpeg 使用，不需要釋放。
            let handle = unsafe { LoadLibraryW(wide.as_ptr()) };
            if handle.is_null() {
                return Err(format!("找不到 FFmpeg 的 {dll}，請確認 FFmpeg DLL 的位置（見 README）"));
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod dll_search {
    pub fn add_ffmpeg_dll_directory() {}
    pub fn ensure_ffmpeg_dlls_loadable() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffmpeg_loads_and_reports_bundled_libavformat_version() {
        let avformat_major = init_ffmpeg().expect("FFmpeg 應該能初始化");
        // 專案內附的 FFmpeg 9.1 build 帶的是 avformat-63.dll
        assert_eq!(avformat_major, 63);
    }
}
