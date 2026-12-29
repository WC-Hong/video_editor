import { Channel, invoke } from "@tauri-apps/api/core";
import { ReverseRange } from "./reverseRange";

/** 涵蓋這個範圍的倒放檔實際的範圍；還沒有時是 null。檔案的範圍有捨入誤差，回傳的一定涵蓋要求的範圍。 */
export async function findReverse(range: ReverseRange): Promise<{ start: number; end: number } | null> {
  const found = await invoke<[number, number] | null>("find_reverse", { ...range });
  return found && { start: Math.min(found[0], range.start), end: Math.max(found[1], range.end) };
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
