import { Channel, invoke } from "@tauri-apps/api/core";
import { ReverseRange } from "./reverseRange";

/** 已經有涵蓋這個範圍的倒放檔 */
export function hasReverse(range: ReverseRange): Promise<boolean> {
  return invoke("has_reverse", { ...range });
}

/** 產生倒放檔，完成或取消後才 resolve；失敗時丟出錯誤訊息。onProgress 收到的是 0~1。 */
export function prepareReverse(
  range: ReverseRange,
  onProgress: (progress: number) => void,
): Promise<"finished" | "cancelled"> {
  const channel = new Channel<number>();
  channel.onmessage = onProgress;
  return invoke("prepare_reverse", { ...range, onProgress: channel });
}

export function cancelReverse(): Promise<void> {
  return invoke("cancel_reverse");
}
