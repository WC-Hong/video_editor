/** 軌道和片段的復原紀錄（純邏輯）。選取和剪貼簿不算編輯，不會產生紀錄。 */
import { Timeline, Track, findClip } from "./timeline";

/** 最多可以復原幾步 */
const MAX_STEPS = 100;

export interface History {
  timeline: Timeline;
  /** 可以復原的步驟，最近的在最後 */
  past: Track[][];
  /** 可以重做的步驟，最近復原的在最後 */
  future: Track[][];
}

/** 從這個狀態重新開始，沒有任何紀錄。開啟專案時也用它清空紀錄。 */
export function startHistory(timeline: Timeline): History {
  return { timeline, past: [], future: [] };
}

/** 修改編輯區。軌道或片段真的改變時才記錄一步，並清空可以重做的步驟。 */
export function edit(history: History, update: (timeline: Timeline) => Timeline): History {
  const { timeline, past } = history;
  const next = update(timeline);
  if (next === timeline) return history;
  if (sameTracks(next.tracks, timeline.tracks)) return { ...history, timeline: next };
  return { timeline: next, past: [...past, timeline.tracks].slice(-MAX_STEPS), future: [] };
}

export function undo(history: History): History {
  const { timeline, past, future } = history;
  const tracks = past.at(-1);
  if (!tracks) return history;
  return { timeline: restore(timeline, tracks), past: past.slice(0, -1), future: [...future, timeline.tracks] };
}

export function redo(history: History): History {
  const { timeline, past, future } = history;
  const tracks = future.at(-1);
  if (!tracks) return history;
  return { timeline: restore(timeline, tracks), past: [...past, timeline.tracks], future: future.slice(0, -1) };
}

function sameTracks(a: Track[], b: Track[]): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** 換成記錄的軌道；選取的片段已經不存在時取消選取。 */
function restore(timeline: Timeline, tracks: Track[]): Timeline {
  const restored = { ...timeline, tracks };
  const { selectedClipId } = timeline;
  return selectedClipId && !findClip(restored, selectedClipId) ? { ...restored, selectedClipId: null } : restored;
}
