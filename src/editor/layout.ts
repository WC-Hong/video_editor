/** 編輯區的尺寸。時間尺和軌道高度要和 layout/panelSizes.ts 的最小編輯區高度一致。 */
export const TRACK_HEADER_WIDTH = 88;
export const RULER_HEIGHT = 28;
export const TRACK_HEIGHT = 64;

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

/** 滑鼠在編輯區上的位置 */
export type TimelinePoint =
  | { kind: "track"; trackId: string; time: number }
  /** 在最上面那條軌道的上方（時間尺上） */
  | { kind: "aboveTop"; time: number };

/**
 * 找出畫面座標底下是哪條軌道的哪個時間點。
 * 軌道元素帶有 data-track-id，時間尺帶有 data-ruler；兩者的左邊緣都是時間 0。
 */
export function locateTimelinePoint(clientX: number, clientY: number, pxPerSecond: number): TimelinePoint | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (!(el instanceof HTMLElement)) continue;
    const trackId = el.dataset.trackId;
    if (trackId) {
      const time = Math.max(0, (clientX - el.getBoundingClientRect().left) / pxPerSecond);
      return { kind: "track", trackId, time };
    }
    if (el.dataset.ruler !== undefined) {
      const time = Math.max(0, (clientX - el.getBoundingClientRect().left) / pxPerSecond);
      return { kind: "aboveTop", time };
    }
  }
  return null;
}
