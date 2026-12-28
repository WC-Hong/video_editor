import { Clip, sourceTimeAt } from "./timeline";

/** 縮圖時間點的精度（秒）：縮放時相近的時間點可以共用快取 */
const TIME_QUANTUM = 0.1;
/** 片段頭尾的時間點精度（秒），和縮圖快取的 key 一致 */
const EDGE_QUANTUM = 0.01;

/**
 * 片段裡素材時間 `time` 的那格幀圖要用哪個時間點的縮圖。
 * 取到 0.1 秒，但不超出片段自己的段落：分割後的兩半不會顯示到對方的畫面。
 */
function filmstripTime(time: number, clip: Pick<Clip, "sourceStart" | "duration">): number {
  const first = Math.ceil(clip.sourceStart / EDGE_QUANTUM) * EDGE_QUANTUM;
  const last = (Math.ceil((clip.sourceStart + clip.duration) / EDGE_QUANTUM) - 1) * EDGE_QUANTUM;
  const rounded = Math.round(time / TIME_QUANTUM) * TIME_QUANTUM;
  return Math.max(first, Math.min(last, rounded));
}

/** 片段平均分成 count 格，每格顯示它開始那一刻的畫面。回傳每格要用哪個時間點的縮圖。 */
export function filmstripTimes(clip: Clip, count: number): number[] {
  // 定鏡的每一格都是同一個畫面
  const range = clip.freeze === undefined ? clip : { sourceStart: clip.freeze, duration: EDGE_QUANTUM };
  return Array.from({ length: count }, (_, i) =>
    filmstripTime(sourceTimeAt(clip, clip.start + (i * clip.duration) / count), range),
  );
}
