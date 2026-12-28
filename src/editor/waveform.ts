import { Clip } from "./timeline";

/** 每秒幾個波形點，要和 Rust 的 waveform.rs 一致 */
const PEAKS_PER_SECOND = 100;
/** 浮點誤差的容許範圍 */
const EPSILON = 1e-6;

/**
 * 把片段使用的素材段落平均分成 count 格，依播放的順序回傳每格裡的最大音量（0~255）。
 * peaks 是整個素材的波形；超出結尾的部分是無聲。
 */
export function waveformColumns(
  peaks: Uint8Array,
  clip: Pick<Clip, "sourceStart" | "duration" | "reversed">,
  count: number,
): number[] {
  const first = clip.sourceStart * PEAKS_PER_SECOND;
  const peaksPerColumn = (clip.duration * PEAKS_PER_SECOND) / count;
  const columns = Array.from({ length: count }, (_, i) => {
    const from = Math.floor(first + i * peaksPerColumn + EPSILON);
    const to = Math.max(from + 1, Math.ceil(first + (i + 1) * peaksPerColumn - EPSILON));
    let max = 0;
    for (let p = from; p < to && p < peaks.length; p++) max = Math.max(max, peaks[p]);
    return max;
  });
  return clip.reversed ? columns.reverse() : columns;
}
