/** 匯出確認窗口要顯示的提醒（純邏輯）。 */

import { Clip, Timeline } from "../editor/timeline";
import { Asset, fileName } from "../library/asset";

export interface Warning {
  message: string;
  /** 有問題的片段或檔案；沒有要列出的東西時是空的 */
  items: string[];
}

interface Input {
  timeline: Timeline;
  assets: Asset[];
  /** filesUsed 列出的檔案裡，現在找不到的 */
  gone: string[];
  /** 匯出的位置已經有同名檔案 */
  replaces: boolean;
}

const clipsOf = (timeline: Timeline) => timeline.tracks.flatMap((t) => t.clips);

/** 匯出會讀取的檔案，匯出前要檢查還在不在。已經標示成遺失的不用檢查。 */
export function filesUsed(timeline: Timeline, assets: Asset[]): string[] {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const paths = clipsOf(timeline).flatMap(({ assetId, color }) => {
    const asset = byId.get(assetId);
    return [
      ...(asset && !asset.missing ? [asset.path] : []),
      ...(color?.lut && color.lutEnabled ? [color.lut.path] : []),
    ];
  });
  return [...new Set(paths)];
}

export function exportWarnings({ timeline, assets, gone, replaces }: Input): Warning[] {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const isGone = new Set(gone);
  const clips = clipsOf(timeline);

  const segments = clips.flatMap((clip) => {
    const asset = byId.get(clip.assetId);
    const missing = asset && (asset.missing || isGone.has(asset.path));
    return missing ? [`${asset.name}（${timeRange(clip)}）`] : [];
  });

  // 開啟專案時找不到的 LUT 已經關閉「套用」，但那不是使用者決定的，所以仍要提醒
  const luts = new Map<string, string>();
  for (const { color } of clips) {
    if (!color?.lut) continue;
    const { path, missing } = color.lut;
    const key = path.toLowerCase();
    if ((missing || (color.lutEnabled && isGone.has(path))) && !luts.has(key)) luts.set(key, fileName(path));
  }

  const warnings: Warning[] = [];
  if (replaces) warnings.push({ message: "會取代現有檔案", items: [] });
  if (segments.length > 0) {
    warnings.push({ message: "找不到這些片段的素材，這幾段會是黑屏、無聲", items: segments });
  }
  if (luts.size > 0) {
    warnings.push({ message: "找不到這些 LUT，使用它們的片段不會套用", items: [...luts.values()] });
  }
  return warnings;
}

function timeRange({ start, duration }: Clip): string {
  return `${formatTime(start)}～${formatTime(start + duration)}`;
}

/** 分:秒，超過一小時時是 時:分:秒 */
function formatTime(seconds: number): string {
  const total = Math.round(seconds);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const rest = `${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}
