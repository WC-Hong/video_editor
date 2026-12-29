use std::path::{Path, PathBuf};

fn main() {
    delay_load_ffmpeg();
    tauri_build::build()
}

/// 開發模式和 cargo test 的 exe 旁邊沒有 FFmpeg DLL，PATH 上也沒有。
/// 所以把 FFmpeg DLL 改成 delay-load：`media::init_ffmpeg` 在第一次呼叫 FFmpeg 之前，
/// 先把 `$FFMPEG_DIR/bin` 加進 DLL 搜尋路徑。
///
/// FFmpeg build 附的 `*.lib` 是 MinGW 格式的 import library，MSVC linker 沒辦法對它做
/// delay-load，所以用同一份 `*.def` 重新產生 MSVC 格式的 import library，並讓 linker 優先找到它們。
fn delay_load_ffmpeg() {
    println!("cargo:rerun-if-env-changed=FFMPEG_DIR");
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc") {
        return;
    }
    let Ok(ffmpeg_dir) = std::env::var("FFMPEG_DIR") else {
        return;
    };
    let lib_dir = Path::new(&ffmpeg_dir).join("lib");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("ffmpeg-implib");
    std::fs::create_dir_all(&out_dir).unwrap();

    let target = std::env::var("TARGET").unwrap();
    let lib_exe = cc::windows_registry::find_tool(&target, "lib.exe")
        .expect("找不到 MSVC 的 lib.exe");
    let machine = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "x86_64" => "X64",
        "x86" => "X86",
        "aarch64" => "ARM64",
        arch => panic!("不支援的架構 {arch}"),
    };

    let mut dlls = Vec::new();
    let entries = std::fs::read_dir(&lib_dir)
        .unwrap_or_else(|e| panic!("讀不到 FFmpeg lib 資料夾 {}: {e}", lib_dir.display()));
    for entry in entries.flatten() {
        let def = entry.path();
        if def.extension().is_none_or(|ext| ext != "def") {
            continue;
        }
        // avcodec-63.def → DLL 名稱 avcodec-63.dll，import library 名稱 avcodec.lib
        let stem = def.file_stem().unwrap().to_string_lossy().into_owned();
        let (lib_name, _) = stem.rsplit_once('-').expect("def 檔名應該是 <名稱>-<版本>.def");
        let dll = format!("{stem}.dll");

        let status = lib_exe
            .to_command()
            .arg("/NOLOGO")
            .arg(format!("/MACHINE:{machine}"))
            .arg(format!("/DEF:{}", def.display()))
            .arg(format!("/NAME:{dll}"))
            .arg(format!("/OUT:{}", out_dir.join(format!("{lib_name}.lib")).display()))
            .status()
            .expect("無法執行 lib.exe");
        assert!(status.success(), "lib.exe 產生 {lib_name}.lib 失敗");

        println!("cargo:rerun-if-changed={}", def.display());
        println!("cargo:rustc-link-arg=/DELAYLOAD:{dll}");
        dlls.push(dll);
    }
    // delay-load 找不到 DLL 時程式會直接崩潰、不會回傳錯誤，
    // 所以讓 media::init_ffmpeg 先逐一確認這些 DLL 載入得了。
    println!("cargo:rustc-env=FFMPEG_DLLS={}", dlls.join(";"));
    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-arg=delayimp.lib");
}

