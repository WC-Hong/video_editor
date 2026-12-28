/** 片段的色彩調整（純邏輯）。實際的色彩處理在 Rust 的 color.rs。 */

/** 拉桿的範圍都是 -COLOR_RANGE～COLOR_RANGE，0 代表不調整 */
export const COLOR_RANGE = 50;

export const MAX_LUT_STRENGTH = 100;

/** 片段使用的 LUT 檔案，只記錄位置 */
export interface Lut {
  path: string;
}

export interface ColorAdjustment {
  /** 還沒選過時是 null */
  lut: Lut | null;
  /** 「套用」有沒有打開 */
  lutEnabled: boolean;
  /** 0～MAX_LUT_STRENGTH */
  lutStrength: number;
  temperature: number;
  tint: number;
  saturation: number;
  exposure: number;
  contrast: number;
}

/** 沒有任何調整 */
export const NO_COLOR: ColorAdjustment = {
  lut: null,
  lutEnabled: false,
  lutStrength: MAX_LUT_STRENGTH,
  temperature: 0,
  tint: 0,
  saturation: 0,
  exposure: 0,
  contrast: 0,
};

/** 和沒有任何調整相同時回傳 undefined：片段省略 color 就代表沒有調整。 */
export function normalizeColor(color: ColorAdjustment): ColorAdjustment | undefined {
  const keys = Object.keys(NO_COLOR) as (keyof ColorAdjustment)[];
  return keys.every((key) => color[key] === NO_COLOR[key]) ? undefined : color;
}
