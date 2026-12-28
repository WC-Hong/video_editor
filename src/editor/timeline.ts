/**
 * 編輯區資料模型（純邏輯、不依賴 UI，見 ADR 0002）。
 * 每個操作都是「舊狀態 + 參數 → 新狀態」，不會修改舊狀態。時間單位一律是秒。
 */
import { ColorAdjustment, Lut, NO_COLOR, normalizeColor } from "../color/color";
import { nextIdNumber } from "../nextId";
import { Mask, MaskShape, adjustMask, changeMaskShape, createMask } from "../shape/mask";
import { Crop, NO_TRANSFORM, Size, Transform, clipSize, normalizeTransform, recrop } from "../shape/shape";

/** 片段的種類，決定可以放在哪種軌道上 */
export type ClipType = "video" | "audio";
/** 軌道的種類；目前還沒有特效片段，特效軌道是預留的 */
export type TrackType = "effect" | ClipType;

/** 軌道種類由上到下的固定順序 */
const TRACK_ORDER: TrackType[] = ["effect", "video", "audio"];

/** 素材放到軌道上之後的一個實例。L 是記錄 LUT 位置的方式，見 ColorAdjustment。 */
export interface Clip<L = Lut> {
  id: string;
  type: ClipType;
  assetId: string;
  /** 在軌道上的起點時間 */
  start: number;
  /** 對應素材的哪一段：起點和長度。剛放上軌道時是素材的完整長度，分割後是其中一段。 */
  sourceStart: number;
  duration: number;
  /** 聲音已經分離成獨立的音軌片段，這個片段不再有聲音 */
  audioDetached?: boolean;
  /** 色彩調整，只有影片片段才有；省略代表沒有任何調整 */
  color?: ColorAdjustment<L>;
  /** 位置、縮放、鏡像和旋轉，只有影片片段才有；省略代表沒有改變。crop、mask 也一樣 */
  transform?: Transform;
  crop?: Crop;
  mask?: Mask;
  /** 倒著播放素材的那一段 */
  reversed?: boolean;
  /** 倒放的影片片段，處理過的素材範圍（秒）。分割後的兩半共用同一份，所以可能比片段長 */
  reversedRange?: { start: number; end: number };
  /** 定鏡：畫面固定是素材的這個時間點（秒），沒有聲音 */
  freeze?: number;
}

export interface Track<L = Lut> {
  id: string;
  type: TrackType;
  /** 依起點時間排序，彼此不重疊 */
  clips: Clip<L>[];
}

export interface Timeline {
  /** 由上到下，依特效、影片、聲音的順序。除了唯一的影片軌道，不會有空的軌道 */
  tracks: Track[];
  /** 目前選取的片段（最多一個） */
  selectedClipId: string | null;
  /** 剪貼簿：最多一個片段，並記錄它是來自剪下還是複製 */
  clipboard: { clip: Clip; source: "cut" | "copy" } | null;
  /** 用來產生軌道和片段的 id */
  nextId: number;
}

/** 放下或貼上片段的位置 */
export type Target =
  /** 在一條軌道上；有 edge 時是在它的上緣或下緣，要在那裡新增一條軌道 */
  | { kind: "track"; trackId: string; time: number; edge?: "above" | "below" }
  /** 在所有軌道的上方（時間尺上） */
  | { kind: "aboveTop"; time: number }
  /** 在所有軌道下方的空白處 */
  | { kind: "belowBottom"; time: number };

/** 一開始只有一條空的影片軌道。 */
export function createTimeline(): Timeline {
  return insertTrack({ tracks: [], selectedClipId: null, clipboard: null, nextId: 1 }, "video", 0).timeline;
}

/** 從專案檔的軌道開始編輯。新的軌道和片段 id 不會和檔案裡的重複。 */
export function openTimeline(tracks: Track[]): Timeline {
  const nextId = nextIdNumber(tracks.flatMap((t) => [t.id, ...t.clips.map((c) => c.id)]));
  return { tracks, selectedClipId: null, clipboard: null, nextId };
}

/** 在第 index 個位置新增一條空軌道。 */
function insertTrack(timeline: Timeline, type: TrackType, index: number): { timeline: Timeline; trackId: string } {
  const track: Track = { id: `track-${timeline.nextId}`, type, clips: [] };
  const tracks = [...timeline.tracks.slice(0, index), track, ...timeline.tracks.slice(index)];
  return { timeline: { ...timeline, tracks, nextId: timeline.nextId + 1 }, trackId: track.id };
}

/** 這個種類的第一條軌道在哪個位置；還沒有這種軌道時，是它應該出現的位置。 */
function firstTrackIndex(timeline: Timeline, type: TrackType): number {
  const order = TRACK_ORDER.indexOf(type);
  const index = timeline.tracks.findIndex((t) => TRACK_ORDER.indexOf(t.type) >= order);
  return index === -1 ? timeline.tracks.length : index;
}

/** 移除空的軌道，但至少保留一條影片軌道，即使它是空的。 */
function removeEmptyTracks(timeline: Timeline): Timeline {
  const hasVideo = timeline.tracks.some((t) => t.type === "video" && t.clips.length > 0);
  const kept = hasVideo ? undefined : timeline.tracks.find((t) => t.type === "video");
  const tracks = timeline.tracks.filter((t) => t === kept || t.clips.length > 0);
  return tracks.length === timeline.tracks.length ? timeline : { ...timeline, tracks };
}

/** 軌道標頭上的名稱：影片軌道由下到上是 V1、V2，聲音軌道由上到下是 A1、A2。 */
export function trackLabel(timeline: Timeline, track: Track): string {
  const sameType = timeline.tracks.filter((t) => t.type === track.type);
  const index = sameType.indexOf(track);
  if (track.type === "audio") return `A${index + 1}`;
  return `${track.type === "video" ? "V" : "E"}${sameType.length - index}`;
}

/** 從素材產生片段需要的資訊 */
export interface AssetRef {
  id: string;
  duration: number;
}

/** 從素材產生片段，放在指定的位置；會重疊時套用吸附規則。那裡不能放時狀態不變。 */
export function placeClip(timeline: Timeline, asset: AssetRef, target: Target): Timeline {
  const [id, next] = newClipId(timeline);
  const clip: Clip = {
    id,
    type: "video",
    assetId: asset.id,
    start: target.time,
    sourceStart: 0,
    duration: asset.duration,
  };
  return insertClip(next, clip, target) ?? timeline;
}

/** 產生新片段的 id，回傳 id 和遞增過 nextId 的狀態。 */
function newClipId(timeline: Timeline): [string, Timeline] {
  return [`clip-${timeline.nextId}`, { ...timeline, nextId: timeline.nextId + 1 }];
}

/**
 * 找出片段要放進哪條軌道，需要時先新增一條同類的軌道。
 * 軌道不存在或類型不符時，不能放，回傳 null。
 */
function resolveTrack(timeline: Timeline, type: ClipType, target: Target) {
  if (target.kind === "aboveTop") {
    return type === "video" ? insertTrack(timeline, "video", firstTrackIndex(timeline, "video")) : null;
  }
  if (target.kind === "belowBottom") {
    return type === "audio" ? insertTrack(timeline, "audio", timeline.tracks.length) : null;
  }
  const index = timeline.tracks.findIndex((t) => t.id === target.trackId);
  if (index === -1 || timeline.tracks[index].type !== type) return null;
  if (!target.edge) return { timeline, trackId: target.trackId };
  return insertTrack(timeline, type, target.edge === "above" ? index : index + 1);
}

/** 把片段放到指定的位置（起點依吸附規則調整），維持依起點排序。那裡不能放時回傳 null。 */
function insertClip(timeline: Timeline, clip: Clip, target: Target): Timeline | null {
  const resolved = resolveTrack(timeline, clip.type, target);
  if (!resolved) return null;
  const inserted = updateTrack(resolved.timeline, resolved.trackId, (track) => {
    // 緊貼在別的片段前面時，浮點誤差可能讓起點比 0 小一點點
    const start = Math.max(0, snapStart(track.clips, Math.max(0, target.time), clip.duration));
    return {
      ...track,
      clips: [...track.clips, { ...clip, start }].sort((a, b) => a.start - b.start),
    };
  });
  return removeEmptyTracks(inserted);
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

/** 把片段移到指定的位置（可以換軌道）；會重疊時套用吸附規則。那裡不能放時狀態不變。 */
export function moveClip(timeline: Timeline, clipId: string, target: Target): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const { clip, track } = found;
  if (track.clips.length === 1 && isBeside(timeline, track, target)) {
    // 新增的軌道會取代變空的原軌道，等於留在原本的軌道
    target = { kind: "track", trackId: track.id, time: target.time };
  }
  return insertClip(takeClip(timeline, clipId), clip, target) ?? timeline;
}

/** 在這個位置新增的軌道，是不是緊鄰著 track */
function isBeside(timeline: Timeline, track: Track, target: Target): boolean {
  if (target.kind === "aboveTop") return track === timeline.tracks.find((t) => t.type === "video");
  if (target.kind === "belowBottom") return track.type === "audio" && track === timeline.tracks.at(-1);
  if (!target.edge) return false;
  const index = timeline.tracks.findIndex((t) => t.id === target.trackId);
  if (timeline.tracks[index]?.type !== track.type) return false;
  const inserted = target.edge === "above" ? index : index + 1;
  const own = timeline.tracks.indexOf(track);
  return inserted === own || inserted === own + 1;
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

/** 從軌道上移除片段，原位置留下空白；軌道變空時一起移除。 */
function removeClip(timeline: Timeline, clipId: string): Timeline {
  return removeEmptyTracks(takeClip(timeline, clipId));
}

/** 從軌道上拿掉片段，軌道變空也先留著。 */
function takeClip(timeline: Timeline, clipId: string): Timeline {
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
    clips: t.clips.map((c) => (c.start >= gap.end - EPSILON ? { ...c, start: Math.max(0, c.start - length) } : c)),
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

/** 片段能不能在這個時間點分割：時間點要在片段內，而且兩半都不能太短。 */
function canSplitClip(clip: Clip, time: number): boolean {
  return time - clip.start >= MIN_SPLIT_DURATION - EPSILON && end(clip) - time >= MIN_SPLIT_DURATION - EPSILON;
}

/** 時間點 `time` 是不是在片段內 */
export function isInside(clip: Clip, time: number): boolean {
  return clip.start <= time + EPSILON && time + EPSILON < end(clip);
}

/** 在時間點分割會作用在哪個片段：有選取時是選取的片段，否則是最上層的影片片段。不能分割時是 undefined。 */
function splitTarget(timeline: Timeline, time: number): { clip: Clip; track: Track } | undefined {
  const target = timeline.selectedClipId === null ? topVideoClip(timeline, time) : selectedClip(timeline);
  return target && canSplitClip(target.clip, time) ? target : undefined;
}

function topVideoClip(timeline: Timeline, time: number): { clip: Clip; track: Track } | undefined {
  for (const track of timeline.tracks) {
    const clip = track.type === "video" ? track.clips.find((c) => isInside(c, time)) : undefined;
    if (clip) return { clip, track };
  }
  return undefined;
}

export function canSplit(timeline: Timeline, time: number): boolean {
  return splitTarget(timeline, time) !== undefined;
}

/** 切成緊貼的兩半。倒放的片段先播素材較後面的部分。 */
function halves(clip: Clip, time: number, rightId: string): [Clip, Clip] {
  const leftDuration = time - clip.start;
  const rightDuration = clip.duration - leftDuration;
  const left = { ...clip, duration: leftDuration };
  const right = { ...clip, id: rightId, start: time, duration: rightDuration };
  // 定鏡的每一刻都是同一個畫面
  if (clip.freeze === undefined) {
    if (clip.reversed) left.sourceStart = clip.sourceStart + rightDuration;
    else right.sourceStart = clip.sourceStart + leftDuration;
  }
  return [left, right];
}

/** 把一個片段換成其他片段 */
function replaceClip(timeline: Timeline, trackId: string, clipId: string, clips: Clip[]): Timeline {
  return updateTrack(timeline, trackId, (t) => ({
    ...t,
    clips: t.clips.flatMap((c) => (c.id === clipId ? clips : [c])),
  }));
}

/** 在時間點把片段切成兩個。有選取時選中右半，沒有選取時維持沒有選取。不能分割時什麼都不做。 */
export function split(timeline: Timeline, time: number): Timeline {
  const target = splitTarget(timeline, time);
  if (!target) return timeline;
  const { clip, track } = target;
  const [id, next] = newClipId(timeline);
  return {
    ...replaceClip(next, track.id, clip.id, halves(clip, time, id)),
    selectedClipId: timeline.selectedClipId === null ? null : id,
  };
}

/** 在時間點分割，再刪除左邊或右邊的那一半，留下空白。有選取時，選取留下的那一半。 */
export function splitAndDelete(timeline: Timeline, time: number, side: "left" | "right"): Timeline {
  const target = splitTarget(timeline, time);
  if (!target) return timeline;
  const { clip, track } = target;
  // 留下的那一半就是原本的片段，所以選取也不用改變
  const [left, right] = halves(clip, time, clip.id);
  return replaceClip(timeline, track.id, clip.id, [side === "left" ? right : left]);
}

/** 倒放時往前一點點，才會落在時間點之前的那一幀。要和 Rust 的 backward.rs 一致 */
const REVERSE_OFFSET = 0.0012;

/** 片段在時間點 `time` 顯示素材的哪個時間點 */
export function sourceTimeAt(clip: Clip, time: number): number {
  if (clip.freeze !== undefined) return clip.freeze;
  const offset = time - clip.start;
  return clip.reversed
    ? Math.max(0, clip.sourceStart + clip.duration - offset - REVERSE_OFFSET)
    : clip.sourceStart + offset;
}

/** 倒放檔的 fps，要和 Rust 的 reverse.rs 一致 */
const REVERSE_FPS = 30;
/** 倒放檔記錄的時間會有捨入誤差（秒） */
const REVERSE_ROUNDING = 0.0006;

/** 預覽時看到的是素材的哪個時間點。倒放檔只有 30 fps，看到的不一定是最接近的那一幀。 */
function seenSourceTime(clip: Clip, time: number): number {
  if (!clip.reversed || !clip.reversedRange) return sourceTimeAt(clip, time);
  const { end } = clip.reversedRange;
  const inFile = end - (clip.sourceStart + clip.duration) + (time - clip.start);
  return Math.max(0, end - Math.floor((inFile + REVERSE_ROUNDING) * REVERSE_FPS) / REVERSE_FPS - REVERSE_OFFSET);
}

/** 定鏡片段的長度（秒） */
const FREEZE_DURATION = 3;

/** 能不能在這個時間點插入選取片段的定鏡 */
export function canFreeze(timeline: Timeline, time: number): boolean {
  const clip = selectedClip(timeline)?.clip;
  return clip?.type === "video" && clip.freeze === undefined && canSplitClip(clip, time);
}

/** 在時間點分割選取的片段，插入定鏡片段並選中它；同一條軌道後面的片段往後移。不能插入時什麼都不做。 */
export function insertFreeze(timeline: Timeline, time: number): Timeline {
  const selected = selectedClip(timeline);
  if (!selected || !canFreeze(timeline, time)) return timeline;
  const { clip, track } = selected;
  const [rightId, withRight] = newClipId(timeline);
  const [id, next] = newClipId(withRight);
  const [left, right] = halves(clip, time, rightId);
  const { reversed: _reversed, reversedRange: _range, audioDetached: _detached, ...look } = clip;
  const source = seenSourceTime(clip, time);
  const freeze: Clip = { ...look, id, start: time, sourceStart: source, duration: FREEZE_DURATION, freeze: source };
  const inserted = replaceClip(next, track.id, clip.id, [left, freeze, right]);
  return {
    ...updateTrack(inserted, track.id, (t) => ({
      ...t,
      clips: t.clips.map((c, i) => (i > t.clips.indexOf(freeze) ? { ...c, start: c.start + FREEZE_DURATION } : c)),
    })),
    selectedClipId: id,
  };
}

/** 修改一個片段，改成 undefined 的項目會拿掉。片段不存在，或 update 回傳 null 時什麼都不做。 */
function updateClip(timeline: Timeline, clipId: string, update: (clip: Clip) => Partial<Clip> | null): Timeline {
  const found = findClip(timeline, clipId);
  const changes = found && update(found.clip);
  if (!changes) return timeline;
  const changed = Object.entries({ ...found.clip, ...changes }).filter(([, value]) => value !== undefined);
  return replaceClip(timeline, found.track.id, clipId, [Object.fromEntries(changed) as unknown as Clip]);
}

/** 修改影片片段。音軌片段沒有畫面，什麼都不做。 */
function updateVideo(timeline: Timeline, clipId: string, update: (clip: Clip) => Partial<Clip>): Timeline {
  return updateClip(timeline, clipId, (clip) => (clip.type === "video" ? update(clip) : null));
}

/** 改變影片片段的位置、縮放、鏡像或旋轉。 */
export function transformClip(timeline: Timeline, clipId: string, change: (t: Transform) => Transform): Timeline {
  return updateVideo(timeline, clipId, (clip) => ({
    transform: normalizeTransform(change(clip.transform ?? NO_TRANSFORM)),
  }));
}

/** 重新裁切影片片段，留下的部分停在原位。source 是素材的寬高。 */
export function cropClip(timeline: Timeline, clipId: string, crop: Crop, source: Size): Timeline {
  return updateVideo(timeline, clipId, (clip) => recrop(clip, crop, source));
}

/** 套用、換成別的形狀或清除（null）遮罩。source 是素材的寬高，第一次套用時決定遮罩的大小。 */
export function setMaskShape(timeline: Timeline, clipId: string, shape: MaskShape | null, source: Size): Timeline {
  return updateVideo(timeline, clipId, ({ mask, crop }) => {
    if (shape === null) return { mask: undefined };
    return { mask: mask ? changeMaskShape(mask, shape) : createMask(shape, clipSize(source, crop)) };
  });
}

/** 修改遮罩的數值；沒有遮罩時什麼都不做。 */
export function changeMask(timeline: Timeline, clipId: string, changes: Parameters<typeof adjustMask>[1]): Timeline {
  return updateClip(timeline, clipId, ({ mask }) => (mask ? { mask: adjustMask(mask, changes) } : null));
}

/** 能不能倒放：定鏡只有一個畫面，沒有倒放。 */
export const canReverse = (clip: Clip) => clip.freeze === undefined;

/** 倒放或恢復正常。range 是影片片段處理過的素材範圍；音軌片段不用處理，沒有範圍。 */
export function setReversed(timeline: Timeline, clipId: string, reversed: boolean, range?: Clip["reversedRange"]) {
  return updateClip(timeline, clipId, (clip) =>
    canReverse(clip)
      ? { reversed: reversed || undefined, reversedRange: reversed && clip.type === "video" ? range : undefined }
      : null,
  );
}

/** 選取的片段能不能分離聲音。hasAudio 是它的素材有沒有聲音。 */
export function canDetachAudio(timeline: Timeline, hasAudio: boolean): boolean {
  const clip = selectedClip(timeline)?.clip;
  return hasAudio && clip?.type === "video" && !clip.audioDetached && clip.freeze === undefined;
}

/** 把選取片段的聲音分離成音軌片段，放在緊接影片軌道下方的新聲音軌道。不能分離時什麼都不做。 */
export function detachAudio(timeline: Timeline, hasAudio: boolean): Timeline {
  const selected = selectedClip(timeline);
  if (!selected || !canDetachAudio(timeline, hasAudio)) return timeline;
  const { clip, track } = selected;
  const [id, next] = newClipId(timeline);
  // 只帶走和聲音有關的，畫面的設定留在原片段
  const { assetId, start, sourceStart, duration, reversed } = clip;
  const audioClip: Clip = { id, type: "audio", assetId, start, sourceStart, duration, ...(reversed && { reversed }) };
  const { timeline: withTrack, trackId } = insertTrack(next, "audio", firstTrackIndex(next, "audio"));
  const withAudio = updateTrack(withTrack, trackId, (t) => ({ ...t, clips: [audioClip] }));
  return updateTrack(withAudio, track.id, (t) => ({
    ...t,
    clips: t.clips.map((c) => (c.id === clip.id ? { ...c, audioDetached: true } : c)),
  }));
}

/** 修改影片片段的色彩調整，changes 以外的項目不變。片段不存在或是音軌片段時什麼都不做。 */
export function adjustColor(timeline: Timeline, clipId: string, changes: Partial<ColorAdjustment>): Timeline {
  const color = findClip(timeline, clipId)?.clip.color ?? NO_COLOR;
  return setColor(timeline, clipId, normalizeColor({ ...color, ...changes }));
}

/** 恢復影片片段的全部色彩調整。 */
export function resetColor(timeline: Timeline, clipId: string): Timeline {
  return setColor(timeline, clipId, undefined);
}

function setColor(timeline: Timeline, clipId: string, color: ColorAdjustment | undefined): Timeline {
  return updateVideo(timeline, clipId, () => ({ color }));
}

/** 把目前選取的片段複製到剪貼簿。沒有選取時什麼都不做。 */
export function copySelection(timeline: Timeline): Timeline {
  const selected = selectedClip(timeline);
  if (!selected) return timeline;
  return { ...timeline, clipboard: { clip: selected.clip, source: "copy" } };
}

/**
 * 把剪貼簿的片段貼到指定的位置，會重疊時套用吸附規則；貼上的片段成為選取。
 * 剪下的片段貼過之後清空剪貼簿，複製的保留。剪貼簿是空的、或那裡不能放時什麼都不做。
 */
export function paste(timeline: Timeline, target: Target): Timeline {
  const { clipboard } = timeline;
  if (!clipboard) return timeline;
  const [id, next] = newClipId(timeline);
  const pasted = insertClip(next, { ...clipboard.clip, id }, target);
  if (!pasted) return timeline;
  return {
    ...pasted,
    selectedClipId: id,
    clipboard: clipboard.source === "cut" ? null : clipboard,
  };
}
