import { Clip, Track } from "../editor/timeline";
import { Asset } from "../library/asset";

/** 預覽倒放的片段需要的倒放檔：素材的哪一段（秒） */
export interface ReverseRange {
  path: string;
  start: number;
  end: number;
}

export const sameRange = (a: ReverseRange, b: ReverseRange) =>
  a.path === b.path && a.start === b.start && a.end === b.end;

/** 片段需要哪個倒放檔；素材遺失，或不需要倒放檔時是 null。 */
export function rangeOf(clip: Clip, assets: ReadonlyMap<string, Asset>): ReverseRange | null {
  const asset = assets.get(clip.assetId);
  if (clip.type !== "video" || clip.freeze !== undefined || !asset || asset.missing) return null;
  const { start, end } = clip.reversedRange ?? { start: clip.sourceStart, end: clip.sourceStart + clip.duration };
  return { path: asset.path, start, end };
}

/** 所有倒放的片段需要的倒放檔，相同的只列一次。 */
export function rangesNeeded(tracks: Track[], assets: ReadonlyMap<string, Asset>): ReverseRange[] {
  const ranges: ReverseRange[] = [];
  for (const clip of tracks.flatMap((t) => t.clips)) {
    const range = clip.reversed ? rangeOf(clip, assets) : null;
    if (range && !ranges.some((r) => sameRange(r, range))) ranges.push(range);
  }
  return ranges;
}
