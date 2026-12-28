/** 最近用過的 LUT（純邏輯）。只記錄位置，最近用的排最前面。 */
import { Clip } from "../editor/timeline";
import { ColorAdjustment, Lut } from "./color";

const MAX_LUTS = 10;

/** Windows 的路徑不分大小寫 */
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const includesPath = (paths: string[], path: string) => paths.some((p) => samePath(p, path));

/** 使用了一個 LUT：移到最前面。 */
export function addRecentLut(list: string[], path: string): string[] {
  return [path, ...removeLuts(list, [path])].slice(0, MAX_LUTS);
}

export function removeLuts(list: string[], removed: string[]): string[] {
  return list.filter((path) => !includesPath(removed, path));
}


/** 使用者選好、還沒按「套用」的 LUT；lut 是 null 代表選了「無」 */
export interface LutPick {
  clipId: string;
  /** 選的時候片段使用的 LUT */
  from: Lut | null;
  lut: Lut | null;
}

/** combobox 顯示的 LUT。換了片段，或片段的 LUT 已經改變時，之前選的就作廢，顯示片段使用的 LUT。 */
export function selectedLut(clip: Pick<Clip, "id" | "color"> | undefined, pick: LutPick | null): Lut | null {
  const current = clip?.color?.lut ?? null;
  return pick && pick.clipId === clip?.id && pick.from === current ? pick.lut : current;
}

/** 按下「套用」會不會有改變 */
export function canApplyLut({ lut, lutEnabled }: ColorAdjustment, selected: Lut | null): boolean {
  if (!lut || !selected) return lut !== selected;
  return !lutEnabled || !samePath(lut.path, selected.path);
}

export interface LutChoice {
  path: string;
  /** 使用途中不見的檔案，不能選擇 */
  missing: boolean;
}

/** combobox 裡「無」下面的選項：片段使用的 LUT 不在清單裡時，放在最前面。 */
export function lutChoices(clipLut: Lut | null, list: string[], missing: string[]): LutChoice[] {
  const paths = clipLut && !includesPath(list, clipLut.path) ? [clipLut.path, ...list] : list;
  return paths.map((path) => ({ path, missing: includesPath(missing, path) }));
}

export function serializeLutList(list: string[]): string {
  return JSON.stringify(list);
}

/** 還原記錄的清單；沒有紀錄或內容無效時是空的。 */
export function parseLutList(saved: string | null): string[] {
  try {
    const list: unknown = JSON.parse(saved ?? "");
    if (Array.isArray(list) && list.every((path) => typeof path === "string")) {
      return list.reduceRight<string[]>(addRecentLut, []);
    }
  } catch {
    // 不是 JSON，當作沒有紀錄
  }
  return [];
}
