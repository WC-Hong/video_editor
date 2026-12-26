# 影片剪輯器

用 Tauri 2 + React + Rust（ffmpeg-next）做的桌面影片剪輯軟體。名詞定義見 [`GLOSSARY.md`](GLOSSARY.md)，架構決策見 [`docs/adr/`](docs/adr/)。

## 開發環境

- Node.js + Yarn 1
- Rust（MSVC toolchain）和 Visual Studio Build Tools（需要 `lib.exe`、`link.exe`）
- LLVM（給 `ffmpeg-sys-next` 的 bindgen 用）：預設路徑 `C:/Program Files/LLVM/bin`，不同的話改 `src-tauri/.cargo/config.toml` 的 `LIBCLANG_PATH`

### FFmpeg

專案用的是 **FFmpeg 9.1 的 LGPL shared build（win64）**，以動態連結的方式載入。`third-party/` 已經被 `.gitignore` 排除，要自己下載：

1. 到 [BtbN/FFmpeg-Builds releases](https://github.com/BtbN/FFmpeg-Builds/releases) 下載 `ffmpeg-n9.1-latest-win64-lgpl-shared-9.1.zip`
2. 解壓縮到 `third-party/`，結果應該長這樣：

   ```
   third-party/
   └── ffmpeg-n9.1-latest-win64-lgpl-shared-9.1/
       ├── bin/       ← avcodec-63.dll 等 DLL
       ├── include/
       └── lib/       ← *.def、*.lib
   ```

資料夾名稱寫在 `src-tauri/.cargo/config.toml` 的 `FFMPEG_DIR`，換版本時記得一起改，`src-tauri/tauri.conf.json` 的 `bundle.resources` 也是。

開發模式和 `cargo test` 不需要把 DLL 複製到任何地方：`src-tauri/build.rs` 把 FFmpeg DLL 設成 delay-load，程式在第一次呼叫 FFmpeg 之前（`media::init_ffmpeg`）會把 `$FFMPEG_DIR/bin` 加進 DLL 搜尋路徑。

## 指令

```sh
yarn install
yarn tauri dev        # 開發模式啟動
yarn test             # 前端測試（Vitest）
yarn typecheck        # TypeScript 型別檢查
cd src-tauri && cargo test   # Rust 測試
yarn tauri build      # 產生安裝程式
```

## 產生安裝程式

`yarn tauri build` 會在 `src-tauri/target/release/bundle/` 產生兩種安裝程式，擇一使用：

- `nsis/*-setup.exe`
- `msi/*.msi`

第一次執行時 Tauri 會自動下載 NSIS 和 WiX。

`third-party/` 裡的 FFmpeg DLL 會一起打包，安裝後位於 exe 旁邊（設定在 `src-tauri/tauri.conf.json` 的 `bundle.resources`），所以安裝的電腦不需要開發環境。

安裝後，在檔案總管雙擊 `vjson` 專案檔就會用這個程式開啟（`bundle.fileAssociations`）。
