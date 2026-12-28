/** 片段的色彩調整（純邏輯）。實際的色彩處理在 Rust 的 color.rs 和 shaders.hlsl。 */

/** 拉桿的範圍都是 -COLOR_RANGE～COLOR_RANGE，0 代表不調整 */
export const COLOR_RANGE = 50;

export const MAX_LUT_STRENGTH = 100;

/** 片段使用的 LUT 檔案，只記錄位置 */
export interface Lut {
  path: string;
  /** 開啟專案時找不到檔案。relativeTarget 是專案檔的相對位置指向的地方，重新儲存時要保留。 */
  missing?: { relativeTarget: string | null };
}

/** L 是記錄 LUT 位置的方式：編輯時是 Lut，專案檔裡是 SavedLut */
export interface ColorAdjustment<L = Lut> {
  /** 沒有使用 LUT 時是 null */
  lut: L | null;
  /** LUT 有沒有套用。只有開啟專案時找不到 LUT，還沒重新套用的片段是關閉的 */
  lutEnabled: boolean;
  /** 0～MAX_LUT_STRENGTH */
  lutStrength: number;
  temperature: number;
  tint: number;
  saturation: number;
  exposure: number;
  contrast: number;
}

/** 沒有使用 LUT */
export const NO_LUT = { lut: null, lutEnabled: false, lutStrength: MAX_LUT_STRENGTH };

/** 沒有任何調整 */
export const NO_COLOR: ColorAdjustment<never> = {
  ...NO_LUT,
  temperature: 0,
  tint: 0,
  saturation: 0,
  exposure: 0,
  contrast: 0,
};

/** 和沒有任何調整相同時回傳 undefined：片段省略 color 就代表沒有調整。 */
export function normalizeColor<L>(color: ColorAdjustment<L>): ColorAdjustment<L> | undefined {
  const keys = Object.keys(NO_COLOR) as (keyof ColorAdjustment)[];
  return keys.every((key) => color[key] === NO_COLOR[key]) ? undefined : color;
}
