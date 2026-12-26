import { ClipType, Target, TrackType } from "./timeline";

/** 編輯區的尺寸。時間尺和影片軌道的高度要和 layout/panelSizes.ts 的最小編輯區高度一致。 */
export const TRACK_HEADER_WIDTH = 88;
export const RULER_HEIGHT = 28;
const TRACK_HEIGHT = 64;

/** 軌道的高度：和影片無關的軌道是影片軌道的一半。 */
export function trackHeight(type: TrackType): number {
  return type === "video" ? TRACK_HEIGHT : TRACK_HEIGHT / 2;
}

/** 片段離軌道上下緣的距離，要和 App.css 的 .clip 一致 */
const CLIP_MARGIN = 4;

/** 片段長方形的高度 */
export function clipHeight(type: ClipType): number {
  return trackHeight(type) - CLIP_MARGIN * 2;
}

/** 時間軸在最後一個片段的結尾之後多留的長度（秒） */
export const TIMELINE_TAIL_SECONDS = 30;

/** 每秒幾個像素：預設值和 Ctrl+滾輪縮放的範圍 */
export const DEFAULT_PX_PER_SECOND = 40;
export const MIN_PX_PER_SECOND = 2;
export const MAX_PX_PER_SECOND = 600;

/** 時間尺的刻度間隔（秒），挑標籤之間至少有這麼多像素的最小間隔 */
const MIN_LABEL_SPACING_PX = 80;
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

export function rulerStep(pxPerSecond: number): number {
  return TICK_STEPS.find((s) => s * pxPerSecond >= MIN_LABEL_SPACING_PX) ?? TICK_STEPS[TICK_STEPS.length - 1];
}

/** 時間尺標籤：m:ss，刻度小於 1 秒時加上小數。 */
export function formatRulerTime(seconds: number, step: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  const sec = step < 1 ? s.toFixed(1).padStart(4, "0") : String(Math.round(s)).padStart(2, "0");
  return `${m}:${sec}`;
}

/** 離軌道邊緣多近算是上緣或下緣，佔軌道高度的比例 */
const TRACK_EDGE_RATIO = 0.25;

/** 離軌道頂端 offsetY 的位置是上緣還是下緣；在中間時是 undefined。 */
export function trackEdge(offsetY: number, trackHeight: number): "above" | "below" | undefined {
  if (offsetY < trackHeight * TRACK_EDGE_RATIO) return "above";
  if (offsetY > trackHeight * (1 - TRACK_EDGE_RATIO)) return "below";
  return undefined;
}

/**
 * 找出畫面座標底下是編輯區的哪個位置；不在編輯區裡時是 null。
 * 軌道元素帶有 data-track-id，時間尺帶有 data-ruler，軌道下方的空白處帶有 data-below-tracks；它們的左邊緣都是時間 0。
 */
export function locateTimelinePoint(clientX: number, clientY: number, pxPerSecond: number): Target | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (!(el instanceof HTMLElement)) continue;
    const trackId = el.dataset.trackId;
    const belowTracks = el.dataset.belowTracks !== undefined;
    if (!trackId && !belowTracks && el.dataset.ruler === undefined) continue;
    const { left, top, height } = el.getBoundingClientRect();
    const time = Math.max(0, (clientX - left) / pxPerSecond);
    if (trackId) return { kind: "track", trackId, time, edge: trackEdge(clientY - top, height) };
    return { kind: belowTracks ? "belowBottom" : "aboveTop", time };
  }
  return null;
}
