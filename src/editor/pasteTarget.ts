import { Timeline, selectedClip } from "./timeline";

export type CtrlVTarget = { kind: "selectTrackWarning" } | { kind: "paste"; trackId: string; time: number };

/**
 * 按 Ctrl+V 時要貼在哪裡。
 * 滑鼠在軌道上：貼在滑鼠所在的軌道和時間點，不論有沒有選取片段。
 * 滑鼠不在軌道上：貼在選取片段所在的軌道、時間游標的位置；沒有選取片段就警告「請選擇軌道」。
 * @param mouse 滑鼠在編輯區的哪條軌道、哪個時間點；滑鼠不在編輯區的軌道上時是 null
 * @param playhead 時間游標的位置
 */
export function ctrlVTarget(
  timeline: Timeline,
  mouse: { trackId: string; time: number } | null,
  playhead: number,
): CtrlVTarget {
  if (mouse) return { kind: "paste", trackId: mouse.trackId, time: mouse.time };
  const selected = selectedClip(timeline);
  if (!selected) return { kind: "selectTrackWarning" };
  return { kind: "paste", trackId: selected.track.id, time: playhead };
}
