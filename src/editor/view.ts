/**
 * 編輯區的縮放和捲動位置（純函式）。
 * 位置的單位是像素：playheadX 從時間 0 算起；可見範圍不包含軌道標頭蓋住的部分，
 * 從 scrollLeft 開始，寬度是 viewWidth。
 */
import { MAX_PX_PER_SECOND, MIN_PX_PER_SECOND } from "./layout";

/** 縮放一格的倍率取對數；一格約 1.16 倍 */
const ZOOM_PER_STEP = 0.15;

/** 縮放 `steps` 格後每秒幾個像素，正數放大、負數縮小，不超過上下限。 */
export function zoomBy(pxPerSecond: number, steps: number): number {
  return Math.min(MAX_PX_PER_SECOND, Math.max(MIN_PX_PER_SECOND, pxPerSecond * Math.exp(steps * ZOOM_PER_STEP)));
}

/** 縮放後，讓 `time` 出現在可見範圍裡 `offsetX` 的位置，要捲到哪裡。 */
export function scrollForZoom(time: number, offsetX: number, pxPerSecond: number): number {
  return Math.max(0, time * pxPerSecond - offsetX);
}

function isVisible(playheadX: number, scrollLeft: number, viewWidth: number): boolean {
  return playheadX >= scrollLeft && playheadX < scrollLeft + viewWidth;
}

/** 以時間游標為中心縮放時，它要在可見範圍裡的哪個位置：看得到時不變，看不到時置中。 */
export function playheadZoomOffset(playheadX: number, scrollLeft: number, viewWidth: number): number {
  return isVisible(playheadX, scrollLeft, viewWidth) ? playheadX - scrollLeft : viewWidth / 2;
}

/** 時間游標在可見範圍外時，回傳讓它置中的捲動位置；看得到時不用捲動，回傳 null。 */
export function scrollToPlayhead(playheadX: number, scrollLeft: number, viewWidth: number): number | null {
  return isVisible(playheadX, scrollLeft, viewWidth) ? null : Math.max(0, playheadX - viewWidth / 2);
}
