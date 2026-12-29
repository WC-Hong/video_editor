# 匯出時沿用 LGPL 版的 FFmpeg，不使用 x264 和 x265

匯出影片時沿用專案現有的 LGPL 版 FFmpeg。它不包含 x264 和 x265，所以沒有硬體編碼器可用時，H.264、HEVC 和 AV1 分別由 `libopenh264`、`libkvazaar` 和 `libsvtav1` 用 CPU 編碼。

x264 和 x265 是 GPL 授權，改用包含它們的 FFmpeg，散布這個程式時就要遵守 GPL。匯出時會先依序嘗試 nvenc、qsv 和 amf，CPU 編碼只是最後的選擇，不值得為它改變整個程式的授權條件。

## Considered Options

- **GPL 版 FFmpeg**：CPU 編碼可以使用 x264 和 x265，相同位元率下的畫質較好，但散布時要遵守 GPL。

## Consequences

- 沒有硬體編碼器的電腦，用 H.264 和 HEVC 匯出時，相同位元率下的畫質會比使用 x264 和 x265 的軟體差。
- 更換 FFmpeg build 時，要確認它仍是 LGPL 版，而且包含這三個 CPU 編碼器。
