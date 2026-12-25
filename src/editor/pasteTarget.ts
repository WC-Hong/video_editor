import { Timeline, findClip } from "./timeline";

export type CtrlVTarget = { kind: "selectTrackWarning" } | { kind: "paste"; trackId: string; time: number };

/**
 * 按 Ctrl+V 時要貼在哪裡。
 * @param mouse 滑鼠在編輯區的哪條軌道、哪個時間點；滑鼠不在編輯區的軌道上時是 null
 * @param playhead 時間游標的位置
 */
export function ctrlVTarget(
  timeline: Timeline,
  mouse: { trackId: string; time: number } | null,
  playhead: number,
): CtrlVTarget {
  const selected = timeline.selectedClipId ? findClip(timeline, timeline.selectedClipId) : undefined;
  if (!selected) return { kind: "selectTrackWarning" };
  if (mouse) return { kind: "paste", trackId: mouse.trackId, time: mouse.time };
  return { kind: "paste", trackId: selected.track.id, time: playhead };
}
