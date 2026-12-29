import { describe, expect, it } from "vitest";
import { RotatedBox, moveBox, resizeBox, rotateTo } from "./handles";
import { FRAME } from "./shape";

const NEVER = { frame: FRAME, distance: 0 };
const NEAR = { frame: FRAME, distance: 8 };
const MIN = { width: 1, height: 1 };
const box = (change: Partial<RotatedBox> = {}): RotatedBox => ({ x: 0, y: 0, width: 400, height: 200, rotation: 0, ...change });

describe("移動", () => {
  it("靠近中心時吸住，兩個方向分開判斷，並顯示對齊線", () => {
    const { box: moved, guides } = moveBox(box({ x: 100, y: 100 }), { x: -93, y: 0 }, NEAR);
    expect(moved).toMatchObject({ x: 0, y: 100 });
    expect(guides).toEqual([{ axis: "x", at: 0 }]);
  });

  it("邊緣靠近畫面的邊緣時吸住", () => {
    // 右邊在 955、上邊在 -534
    const { box: moved, guides } = moveBox(box(), { x: 755, y: -434 }, NEAR);
    expect(moved).toMatchObject({ x: 760, y: -440 });
    expect(guides).toEqual([{ axis: "x", at: 960 }, { axis: "y", at: -540 }]);
  });

  it("太遠或按住 Ctrl 時不吸，可以移到畫面外面", () => {
    expect(moveBox(box(), { x: 9, y: 20 }, NEAR)).toEqual({ box: box({ x: 9, y: 20 }), guides: [] });
    expect(moveBox(box(), { x: 1, y: -1 }, NEVER)).toEqual({ box: box({ x: 1, y: -1 }), guides: [] });
    expect(moveBox(box(), { x: 5000, y: 0 }, NEVER).box.x).toBe(5000);
  });

  it("旋轉過的矩形，以看到的邊緣對齊", () => {
    // 轉 90 度後寬 200：右邊在 957
    expect(moveBox(box({ rotation: 90 }), { x: 857, y: 100 }, NEAR).box.x).toBeCloseTo(860);
  });
});

describe("拖動頂點", () => {
  it("以對角為基準等比例縮放", () => {
    const { box: resized } = resizeBox(box(), { x: 1, y: 1 }, { x: 600, y: 300 }, MIN, NEVER);
    expect(resized).toEqual({ x: 200, y: 100, width: 800, height: 400, rotation: 0 });
    const { box: smaller } = resizeBox(box(), { x: -1, y: -1 }, { x: 0, y: 0 }, MIN, NEVER);
    expect(smaller).toEqual({ x: 100, y: 50, width: 200, height: 100, rotation: 0 });
  });

  it("滑鼠偏離對角線時仍維持比例", () => {
    const { box: resized } = resizeBox(box(), { x: 1, y: -1 }, { x: 390, y: -40 }, MIN, NEVER);
    expect(resized.width / resized.height).toBeCloseTo(2);
    // 左下角不動
    expect([resized.x - resized.width / 2, resized.y + resized.height / 2]).toEqual([-200, 100]);
  });

  it("不會小於最小的大小，拖過對角也不會翻面", () => {
    const { box: smallest } = resizeBox(box(), { x: 1, y: 1 }, { x: -900, y: -900 }, { width: 20, height: 10 }, NEAR);
    expect(smallest).toEqual({ x: -190, y: -95, width: 20, height: 10, rotation: 0 });
  });

  it("邊緣靠近畫面的邊緣時吸住，仍維持比例", () => {
    // 左上角在 (-200, -100)，右邊拖到 955
    const { box: resized, guides } = resizeBox(box(), { x: 1, y: 1 }, { x: 955, y: 477.5 }, MIN, NEAR);
    expect(resized.width).toBeCloseTo(1160);
    expect(resized.height).toBeCloseTo(580);
    expect(guides).toEqual([{ axis: "x", at: 960 }]);
  });

  it("中心靠近畫面的中心時也吸住", () => {
    const start = box({ x: -300 });
    // 左邊在 -500，寬 996 時中心在 -2
    const { box: resized } = resizeBox(start, { x: 1, y: 1 }, { x: 496, y: 398 }, MIN, NEAR);
    expect(resized.x).toBeCloseTo(0);
    expect(resized.width).toBeCloseTo(1000);
  });

  it("旋轉過的矩形也以對角為基準", () => {
    // 右旋 90 度後，本身的右下角在畫面的左下角 (-100, 200)，對角在 (100, -200)
    const { box: resized } = resizeBox(box({ rotation: 90 }), { x: 1, y: 1 }, { x: -300, y: 600 }, MIN, NEVER);
    expect(resized.width).toBeCloseTo(800);
    expect(resized.height).toBeCloseTo(400);
    expect([resized.x, resized.y].map(Math.round)).toEqual([-100, 200]);
  });
});

describe("拖動邊緣的圓點", () => {
  it("對邊不動，只改變寬或高", () => {
    const { box: wide } = resizeBox(box(), { x: 1, y: 0 }, { x: 300, y: 999 }, MIN, NEVER);
    expect(wide).toEqual({ x: 50, y: 0, width: 500, height: 200, rotation: 0 });
    const { box: tall } = resizeBox(box(), { x: 0, y: -1 }, { x: 999, y: -200 }, MIN, NEVER);
    expect(tall).toEqual({ x: 0, y: -50, width: 400, height: 300, rotation: 0 });
  });

  it("靠近邊緣時吸住", () => {
    const { box: wide } = resizeBox(box(), { x: -1, y: 0 }, { x: -955, y: 0 }, MIN, NEAR);
    expect(wide.width).toBeCloseTo(1160);
  });
});

describe("旋轉", () => {
  const center = { x: 100, y: 100 };
  it("控制點在正上方時是 0 度，順時針增加", () => {
    expect(rotateTo(center, { x: 100, y: 0 }, 0)).toBe(0);
    expect(rotateTo(center, { x: 200, y: 0 }, 0)).toBeCloseTo(45);
    expect(rotateTo(center, { x: 0, y: 100 }, 0)).toBeCloseTo(-90);
  });

  it("靠近 0、90、180 和 270 度時吸住，不吸時照實際的角度", () => {
    expect(rotateTo(center, { x: 200, y: 106 }, 8)).toBe(90);
    expect(rotateTo(center, { x: 105, y: 200 }, 8)).toBe(180);
    expect(rotateTo(center, { x: 0, y: 95 }, 8)).toBe(-90);
    expect(rotateTo(center, { x: 200, y: 106 }, 0)).toBeCloseTo(93.43, 1);
    expect(rotateTo(center, { x: 200, y: 110 }, 8)).toBeCloseTo(95.71, 1);
  });
});
