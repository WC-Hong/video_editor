/** 片段的色彩調整（純邏輯）。實際的色彩處理在 Rust 的 color.rs。 */

/** 拉桿的範圍都是 -COLOR_RANGE～COLOR_RANGE，0 代表不調整 */
export const COLOR_RANGE = 50;

export interface ColorAdjustment {
  temperature: number;
  tint: number;
  saturation: number;
  exposure: number;
  contrast: number;
}

/** 沒有任何調整 */
export const NO_COLOR: ColorAdjustment = { temperature: 0, tint: 0, saturation: 0, exposure: 0, contrast: 0 };

/** 和沒有任何調整相同時回傳 undefined：片段省略 color 就代表沒有調整。 */
export function normalizeColor(color: ColorAdjustment): ColorAdjustment | undefined {
  const keys = Object.keys(NO_COLOR) as (keyof ColorAdjustment)[];
  return keys.every((key) => color[key] === NO_COLOR[key]) ? undefined : color;
}
