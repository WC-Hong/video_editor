import { Channel, invoke } from "@tauri-apps/api/core";
import { TimelineSnapshot } from "../preview/previewClient";
import { AudioCodec, Container, VideoCodec } from "./exportSettings";

/** 和 Rust 的 ExportRequest 一致 */
export interface ExportRequest {
  path: string;
  snapshot: TimelineSnapshot;
  assetPaths: string[];
  width: number;
  height: number;
  fps: number;
  /** bit/s；無損時是 null */
  videoBitRate: number | null;
  videoCodec: VideoCodec;
  container: Container;
  audioCodec: AudioCodec;
}

/** 匯出影片，完成或取消後才 resolve；失敗時丟出錯誤訊息。onProgress 收到的是 0~1。 */
export function exportVideo(
  request: ExportRequest,
  onProgress: (progress: number) => void,
): Promise<"finished" | "cancelled"> {
  const channel = new Channel<number>();
  channel.onmessage = onProgress;
  return invoke("export_video", { request, onProgress: channel });
}

export function cancelExport(): Promise<void> {
  return invoke("cancel_export");
}
