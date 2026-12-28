# 預覽畫面由 Rust 端用 FFmpeg 解碼並合成

> 「送到前端 canvas 顯示」的部分已經由 [ADR 0005](0005-preview-composited-and-shown-by-the-gpu.md) 取代。

預覽區不使用 HTML `<video>` 播放原始檔，而是由 Rust 端用 ffmpeg-next 解碼各軌道的片段、合成出時間游標所在的那一幀，再送到前端 canvas 顯示。這樣做是因為需要多軌疊放、空白顯示黑屏，以及之後輸出影片時能沿用同一套合成邏輯，讓預覽和輸出的結果一致。另外，WebView2 支援的格式有限（例如 MKV、部分 HEVC 無法播放）。

## Considered Options

- **HTML `<video>`**：實作簡單，播放順暢，但多軌合成和片段之間的切換要在前端拼湊，格式也受 WebView2 限制。

## Consequences

- 幀資料從 Rust 傳到前端的效能，是預覽流暢度的關鍵。
- 預覽時的聲音也要由 Rust 端處理，不能依賴瀏覽器播放。
