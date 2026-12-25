/**
 * 編輯區資料模型（純邏輯、不依賴 UI，見 ADR 0002）。
 * 每個操作都是「舊狀態 + 參數 → 新狀態」，不會修改舊狀態。時間單位一律是秒。
 */

/** 素材放到軌道上之後的一個實例。 */
export interface Clip {
  id: string;
  assetId: string;
  /** 在軌道上的起點時間 */
  start: number;
  /** 對應素材的哪一段：起點和長度。剛放上軌道時是素材的完整長度，分割後是其中一段。 */
  sourceStart: number;
  duration: number;
}

export interface Track {
  id: string;
  /** 依起點時間排序，彼此不重疊 */
  clips: Clip[];
}

export interface Timeline {
  /** 由上到下 */
  tracks: Track[];
  /** 目前選取的片段（最多一個） */
  selectedClipId: string | null;
  /** 剪貼簿：最多一個片段，並記錄它是來自剪下還是複製 */
  clipboard: { clip: Clip; source: "cut" | "copy" } | null;
  /** 用來產生軌道和片段的 id */
  nextId: number;
}

const INITIAL_TRACK_COUNT = 3;

export function createTimeline(): Timeline {
  let timeline: Timeline = { tracks: [], selectedClipId: null, clipboard: null, nextId: 1 };
  for (let i = 0; i < INITIAL_TRACK_COUNT; i++) timeline = addTrack(timeline);
  return timeline;
}

/** 在最上方新增一條空軌道。 */
export function addTrack(timeline: Timeline): Timeline {
  const track: Track = { id: `track-${timeline.nextId}`, clips: [] };
  return { ...timeline, tracks: [track, ...timeline.tracks], nextId: timeline.nextId + 1 };
}

/** 從素材產生片段需要的資訊 */
export interface AssetRef {
  id: string;
  duration: number;
}

/** 從素材產生片段，放在指定軌道的時間點；會重疊時套用吸附規則。 */
export function placeClip(timeline: Timeline, asset: AssetRef, trackId: string, time: number): Timeline {
  const [id, next] = newClipId(timeline);
  const clip: Clip = { id, assetId: asset.id, start: time, sourceStart: 0, duration: asset.duration };
  return insertClip(next, clip, trackId);
}

/** 產生新片段的 id，回傳 id 和遞增過 nextId 的狀態。 */
function newClipId(timeline: Timeline): [string, Timeline] {
  return [`clip-${timeline.nextId}`, { ...timeline, nextId: timeline.nextId + 1 }];
}

/** 把片段放進軌道（起點依吸附規則調整），維持依起點排序。 */
function insertClip(timeline: Timeline, clip: Clip, trackId: string): Timeline {
  return updateTrack(timeline, trackId, (track) => {
    const start = snapStart(track.clips, Math.max(0, clip.start), clip.duration);
    return {
      ...track,
      clips: [...track.clips, { ...clip, start }].sort((a, b) => a.start - b.start),
    };
  });
}

/** 浮點誤差的容許範圍 */
const EPSILON = 1e-9;

const end = (clip: Clip) => clip.start + clip.duration;

function fits(clips: Clip[], start: number, duration: number): boolean {
  return (
    start >= -EPSILON &&
    clips.every((c) => start + duration <= c.start + EPSILON || start >= end(c) - EPSILON)
  );
}

/**
 * 吸附規則：目標位置會和其他片段重疊時，從「緊貼前一個片段之後」和「緊貼後一個片段之前」中，
 * 選離原目標最近、而且放得下的位置。都放不下時，往後找第一個放得下的空白；
 * 最後一個片段的後面一定放得下。`clips` 依起點排序。
 */
function snapStart(clips: Clip[], target: number, duration: number): number {
  if (fits(clips, target, duration)) return target;

  const overlapped = clips.filter((c) => target < end(c) - EPSILON && target + duration > c.start + EPSILON);
  const first = overlapped[0];
  const last = overlapped[overlapped.length - 1];
  const candidates = [first.start - duration, end(last)].filter((s) => fits(clips, s, duration));
  if (candidates.length > 0) {
    return candidates.reduce((best, s) => (Math.abs(s - target) < Math.abs(best - target) ? s : best));
  }
  const fallback = clips.find((c) => c.start >= end(last) - EPSILON && fits(clips, end(c), duration));
  // 一定找得到：最後一個片段的後面一定放得下
  return fallback ? end(fallback) : end(last);
}

function updateTrack(timeline: Timeline, trackId: string, update: (track: Track) => Track): Timeline {
  return { ...timeline, tracks: timeline.tracks.map((t) => (t.id === trackId ? update(t) : t)) };
}

/** 時間軸的總長：所有軌道中最後一個片段的結尾。 */
export function timelineDuration(timeline: Timeline): number {
  return Math.max(0, ...timeline.tracks.flatMap((t) => t.clips.map(end)));
}

/** 把片段移到指定軌道的時間點（可以換軌道）；會重疊時套用吸附規則。 */
export function moveClip(timeline: Timeline, clipId: string, trackId: string, time: number): Timeline {
  const clip = findClip(timeline, clipId)?.clip;
  if (!clip || !timeline.tracks.some((t) => t.id === trackId)) return timeline;
  return insertClip(removeClip(timeline, clipId), { ...clip, start: time }, trackId);
}

/** 把片段移到最上面那條軌道的上方：先在最上方新增一條軌道，再放到那條軌道上。 */
export function moveClipToNewTrack(timeline: Timeline, clipId: string, time: number): Timeline {
  if (!findClip(timeline, clipId)) return timeline;
  const withTrack = addTrack(timeline);
  return moveClip(withTrack, clipId, withTrack.tracks[0].id, time);
}

/** 找出片段和它所在的軌道 */
export function findClip(timeline: Timeline, clipId: string): { clip: Clip; track: Track } | undefined {
  for (const track of timeline.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { clip, track };
  }
  return undefined;
}

/** 目前選取的片段和它所在的軌道；沒有選取時是 undefined。 */
export function selectedClip(timeline: Timeline): { clip: Clip; track: Track } | undefined {
  return timeline.selectedClipId ? findClip(timeline, timeline.selectedClipId) : undefined;
}

/** 從軌道上拿掉片段，原位置留下空白。 */
function removeClip(timeline: Timeline, clipId: string): Timeline {
  return {
    ...timeline,
    tracks: timeline.tracks.map((t) =>
      t.clips.some((c) => c.id === clipId) ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t,
    ),
  };
}

/** 軌道上沒有片段的一段時間 [start, end) */
export interface Gap {
  start: number;
  end: number;
}

/** 列出軌道上的空白：第一個片段之前，以及兩個片段之間。最後一個片段之後不算空白。 */
export function trackGaps(track: Track): Gap[] {
  const gaps: Gap[] = [];
  let cursor = 0;
  for (const clip of track.clips) {
    if (clip.start > cursor + EPSILON) gaps.push({ start: cursor, end: clip.start });
    cursor = Math.max(cursor, end(clip));
  }
  return gaps;
}

/** 刪除從 gapStart 開始的空白：同一條軌道上空白之後的片段往前移動空白的長度。 */
export function deleteGap(timeline: Timeline, trackId: string, gapStart: number): Timeline {
  const track = timeline.tracks.find((t) => t.id === trackId);
  const gap = track && trackGaps(track).find((g) => Math.abs(g.start - gapStart) < EPSILON);
  if (!gap) return timeline;
  const length = gap.end - gap.start;
  return updateTrack(timeline, trackId, (t) => ({
    ...t,
    clips: t.clips.map((c) => (c.start >= gap.end - EPSILON ? { ...c, start: c.start - length } : c)),
  }));
}

export function selectClip(timeline: Timeline, clipId: string): Timeline {
  return findClip(timeline, clipId) ? { ...timeline, selectedClipId: clipId } : timeline;
}

export function clearSelection(timeline: Timeline): Timeline {
  return timeline.selectedClipId === null ? timeline : { ...timeline, selectedClipId: null };
}

/** 剪下目前選取的片段：從軌道移除（留下空白），放進剪貼簿。沒有選取時什麼都不做。 */
export function cutSelection(timeline: Timeline): Timeline {
  const selected = selectedClip(timeline);
  if (!selected) return timeline;
  return {
    ...removeClip(timeline, selected.clip.id),
    selectedClipId: null,
    clipboard: { clip: selected.clip, source: "cut" },
  };
}

/** 刪除目前選取的片段：從軌道移除（留下空白），不改變剪貼簿。沒有選取時什麼都不做。 */
export function deleteSelection(timeline: Timeline): Timeline {
  const selected = selectedClip(timeline);
  if (!selected) return timeline;
  return { ...removeClip(timeline, selected.clip.id), selectedClipId: null };
}

/** 分割後每一半最短的長度：預覽的一幀（秒） */
const MIN_SPLIT_DURATION = 1 / 30;

/** 選取的片段能不能在這個時間點分割：時間點要在片段內，而且兩半都不能太短。 */
export function canSplitSelection(timeline: Timeline, time: number): boolean {
  const clip = selectedClip(timeline)?.clip;
  if (!clip) return false;
  return time - clip.start >= MIN_SPLIT_DURATION - EPSILON && end(clip) - time >= MIN_SPLIT_DURATION - EPSILON;
}

/** 在時間點把選取的片段切成緊貼的兩個片段，並選中右半。不能分割時什麼都不做。 */
export function splitSelection(timeline: Timeline, time: number): Timeline {
  const selected = selectedClip(timeline);
  if (!selected || !canSplitSelection(timeline, time)) return timeline;
  const { clip, track } = selected;
  const leftDuration = time - clip.start;
  const [id, next] = newClipId(timeline);
  const left: Clip = { ...clip, duration: leftDuration };
  const right: Clip = {
    ...clip,
    id,
    start: time,
    sourceStart: clip.sourceStart + leftDuration,
    duration: clip.duration - leftDuration,
  };
  return {
    ...updateTrack(next, track.id, (t) => ({
      ...t,
      clips: t.clips.flatMap((c) => (c.id === clip.id ? [left, right] : [c])),
    })),
    selectedClipId: id,
  };
}

/** 把目前選取的片段複製到剪貼簿。沒有選取時什麼都不做。 */
export function copySelection(timeline: Timeline): Timeline {
  const selected = selectedClip(timeline);
  if (!selected) return timeline;
  return { ...timeline, clipboard: { clip: selected.clip, source: "copy" } };
}

/**
 * 把剪貼簿的片段貼到指定軌道的時間點，會重疊時套用吸附規則；貼上的片段成為選取。
 * 剪下的片段貼過之後清空剪貼簿，複製的保留。剪貼簿是空的時候什麼都不做。
 */
export function paste(timeline: Timeline, trackId: string, time: number): Timeline {
  const { clipboard } = timeline;
  if (!clipboard || !timeline.tracks.some((t) => t.id === trackId)) return timeline;
  const [id, next] = newClipId(timeline);
  const clip: Clip = { ...clipboard.clip, id, start: time };
  const pasted = insertClip(next, clip, trackId);
  return {
    ...pasted,
    selectedClipId: clip.id,
    clipboard: clipboard.source === "cut" ? null : clipboard,
  };
}
