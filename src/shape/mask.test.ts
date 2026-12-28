import { describe, expect, it } from "vitest";
import { Mask, MaskShape, adjustMask, changeMaskShape, createMask, isInsideMask } from "./mask";

const mask = (change: Partial<Mask> = {}): Mask => ({
  shape: "rectangle",
  x: 10,
  y: 20,
  rotation: 30,
  width: 400,
  height: 200,
  feather: 40,
  roundness: 50,
  ...change,
});

describe("遮罩的設定", () => {
  it("第一次套用時在正中央，長寬都是片段短邊的一半", () => {
    expect(createMask("star", { width: 1920, height: 800 })).toEqual({
      shape: "star", x: 0, y: 0, rotation: 0, width: 400, height: 400, feather: 0, roundness: 0,
    });
  });

  it("換形狀時保留其他設定；星形和愛心的長寬用較短的邊", () => {
    expect(changeMaskShape(mask(), "circle")).toEqual(mask({ shape: "circle" }));
    expect(changeMaskShape(mask(), "heart")).toEqual(mask({ shape: "heart", width: 200 }));
  });

  it("星形和愛心改一格時另一格跟著變，圓形和矩形分開改", () => {
    const star = mask({ shape: "star", height: 400 });
    expect(adjustMask(star, { height: 90 })).toMatchObject({ width: 90, height: 90 });
    expect(adjustMask(star, { width: 70 })).toMatchObject({ width: 70, height: 70 });
    expect(adjustMask(mask(), { width: 70 })).toMatchObject({ width: 70, height: 200 });
  });

  it("旋轉換算成 0～359 度，其他數值限制在範圍內", () => {
    expect([-90, 360, 725, 359.6].map((rotation) => adjustMask(mask(), { rotation }).rotation)).toEqual([270, 0, 5, 0]);
    expect(adjustMask(mask(), { feather: 140, roundness: -5, width: -1 })).toMatchObject({
      feather: 100, roundness: 0, width: 10,
    });
  });
});

describe("滑鼠是不是在形狀裡面", () => {
  // 和 Rust 的 shape_tests.rs 相同的形狀和位置（寬高 400，數值乘以 2 換算）
  const inside = (shape: MaskShape, [x, y]: number[]) =>
    isInsideMask(mask({ shape, x: 0, y: 0, rotation: 0, width: 400, height: 400, roundness: 0 }), {
      x: (x - 480) * 2,
      y: (y - 270) * 2,
    });

  it.each<[MaskShape, number[][], number[][]]>([
    ["circle", [[383, 270], [480, 173], [412, 202]], [[376, 270], [405, 195], [480, 374]]],
    ["rectangle", [[382, 172], [577, 367]], [[377, 270], [480, 167], [583, 270]]],
    ["star", [[480, 178], [386, 246], [574, 246], [421, 362], [539, 362]], [[480, 355], [400, 200], [560, 200], [385, 320]]],
    ["heart", [[480, 360], [430, 176], [530, 176], [384, 230]], [[480, 175], [390, 350], [570, 350], [383, 175]]],
  ])("%s", (shape, points, outside) => {
    expect(points.map((p) => inside(shape, p))).toEqual(points.map(() => true));
    expect(outside.map((p) => inside(shape, p))).toEqual(outside.map(() => false));
  });

  it("考慮旋轉和圓角", () => {
    const wide = mask({ x: 0, y: 0, rotation: 90, roundness: 0 });
    expect([isInsideMask(wide, { x: 0, y: 190 }), isInsideMask(wide, { x: 190, y: 0 })]).toEqual([true, false]);
    const round = mask({ x: 0, y: 0, rotation: 0, width: 200, roundness: 100 });
    expect([isInsideMask(round, { x: 95, y: 0 }), isInsideMask(round, { x: 80, y: 80 })]).toEqual([true, false]);
  });
});
