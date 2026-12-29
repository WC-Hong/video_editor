/** 快轉/倒轉一次跳幾秒 */
export const SKIP_SECONDS = 5;

export type SkipDirection = "backward" | "forward";

/**
 * 按快轉/倒轉後時間游標的位置：最少到 0，最多到 `end`（最後一個片段的結尾）。
 * 時間游標已經在結尾之後時，快轉不動作。
 */
export function skipTarget(playhead: number, direction: SkipDirection, end: number): number {
  if (direction === "backward") return Math.max(0, playhead - SKIP_SECONDS);
  return Math.max(playhead, Math.min(end, playhead + SKIP_SECONDS));
}
