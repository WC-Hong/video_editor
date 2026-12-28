/** 在預覽區點到哪個片段，以及裁切時要顯示的畫面（純邏輯）。 */
import { Clip, Timeline, findClip, isInside } from "../editor/timeline";
import { isInsideMask } from "../shape/mask";
import { Point, Size, clipBox, toClipPoint, uncropped } from "../shape/shape";

/** 素材的寬高 */
export type SourceSize = (assetId: string) => (Size & { missing?: unknown }) | undefined;

/** 畫面上的這個位置，最上層看得到的片段。裁切掉的部分和遮罩外面不算。 */
export function clipAtPoint(timeline: Timeline, time: number, point: Point, sizeOf: SourceSize): Clip | undefined {
  for (const track of timeline.tracks) {
    if (track.type !== "video") continue;
    const clip = track.clips.find((c) => isInside(c, time));
    const source = clip && sizeOf(clip.assetId);
    // 遺失的素材是黑屏，蓋住整個畫面
    if (clip && source && (source.missing || isVisibleAt(clip, source, point))) return clip;
  }
  return undefined;
}

function isVisibleAt(clip: Clip, source: Size, point: Point): boolean {
  const { x, y, width, height } = clipBox(clip, source);
  if (Math.abs(point.x - x) > width / 2 || Math.abs(point.y - y) > height / 2) return false;
  return !clip.mask || isInsideMask(clip.mask, toClipPoint(point, clip.transform));
}

/** 裁切時的預覽：顯示片段的完整畫面，沒有遮罩，也不被上面的軌道擋住。 */
export function showUncropped(timeline: Timeline, clipId: string, source: Size): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const { crop: _crop, mask: _mask, ...rest } = found.clip;
  const clip: Clip = { ...rest, transform: uncropped(found.clip, source) };
  const tracks = timeline.tracks
    .slice(timeline.tracks.indexOf(found.track))
    .map((t) => (t === found.track ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? clip : c)) } : t));
  return { ...timeline, tracks };
}
