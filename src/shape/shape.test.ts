import { describe, expect, it } from "vitest";
import {
  FULL_CROP,
  NO_TRANSFORM,
  Transform,
  clipBox,
  clipSize,
  dragCrop,
  fromSeenCrop,
  mirror,
  recrop,
  rotateRight,
  toClipPoint,
  toScreenPoint,
  toSeenCrop,
} from "./shape";

const HD = { width: 1280, height: 720 };
const turned = (change: Partial<Transform>): Transform => ({ ...NO_TRANSFORM, ...change });

describe("片段在畫面上的範圍", () => {
  it("沒有改變時，等比例放進 1920×1080 的畫面", () => {
    expect(clipBox({}, HD)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(clipBox({}, { width: 1000, height: 2000 })).toEqual({ x: 0, y: 0, width: 540, height: 1080 });
  });

  it("旋轉 90 度後寬高對調，縮放倍率不變", () => {
    const transform = turned({ x: 10, y: 20, scale: 0.5, rotation: 90 });
    expect(clipBox({ transform }, HD)).toEqual({ x: 10, y: 20, width: 540, height: 960 });
  });

  it("裁切後只剩保留的部分，倍率仍以完整畫面為準", () => {
    const crop = { x: 0, y: 0, width: 0.5, height: 0.25 };
    expect(clipSize(HD, crop)).toEqual({ width: 960, height: 270 });
  });
});

describe("鏡像和旋轉依當下看到的方向", () => {
  /** 片段的左上角在畫面上看到的方向 */
  const seen = (t: Transform) => {
    const { x, y } = toScreenPoint({ x: -1, y: -1 }, t);
    return [x, y];
  };

  it("右旋 90 度：左上角轉到右上角，轉四次回到原位", () => {
    let t = NO_TRANSFORM;
    const corners = [1, 2, 3, 4].map(() => seen((t = rotateRight(t))));
    expect(corners).toEqual([[1, -1], [1, 1], [-1, 1], [-1, -1]]);
    expect(t).toEqual(NO_TRANSFORM);
  });

  it.each([0, 90, 180, 270] as const)("轉了 %i 度後，水平鏡像只左右對調，垂直鏡像只上下對調", (rotation) => {
    for (const mirrorX of [false, true]) {
      const t = turned({ rotation, mirrorX });
      const [x, y] = seen(t);
      expect(seen(mirror(t, "x"))).toEqual([-x, y]);
      expect(seen(mirror(t, "y"))).toEqual([x, -y]);
      // 按兩次恢復原狀
      expect(mirror(mirror(t, "x"), "x")).toEqual(t);
    }
  });

  it("畫面上的位置和片段本身的座標可以互相換算", () => {
    const t = turned({ x: 100, y: -50, scale: 2, rotation: 90, mirrorX: true });
    // 先鏡像 (-30, 40)，再轉成 (-40, -30)，放大後加上位置
    expect(toScreenPoint({ x: 30, y: 40 }, t)).toEqual({ x: 20, y: -110 });
    expect(toClipPoint({ x: 20, y: -110 }, t)).toEqual({ x: 30, y: 40 });
  });
});

describe("裁切", () => {
  it("留下的部分停在原位、大小不變", () => {
    // 保留右下角的四分之一：中心在 (480, 270)
    const crop = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
    const result = recrop({}, crop, HD);
    expect(clipBox(result, HD)).toEqual({ x: 480, y: 270, width: 960, height: 540 });
  });

  it("恢復完整畫面時，回到裁切前的位置", () => {
    const transform = turned({ x: 30, y: 40, scale: 0.5, rotation: 90, mirrorY: true });
    const cropped = recrop({ transform }, { x: 0.25, y: 0, width: 0.5, height: 0.25 }, HD);
    const moved = { ...cropped, transform: { ...cropped.transform!, x: cropped.transform!.x + 7 } };
    expect(recrop(moved, FULL_CROP, HD)).toEqual({ transform: { ...transform, x: 37 } });
  });

  it("沒有裁切也沒有移動時，不留下任何資料", () => {
    expect(recrop({}, FULL_CROP, HD)).toEqual({ crop: undefined, transform: undefined });
  });

  it("旋轉後，看到的矩形和素材的矩形可以互相換算", () => {
    // 素材左邊的四分之一，右旋後在上面
    const crop = { x: 0, y: 0, width: 0.25, height: 1 };
    const seen = { x: 0, y: 0, width: 1, height: 0.25 };
    expect(toSeenCrop(crop, turned({ rotation: 90 }))).toEqual(seen);
    expect(fromSeenCrop(seen, turned({ rotation: 90 }))).toEqual(crop);
    expect(toSeenCrop(crop, turned({ mirrorX: true }))).toEqual({ x: 0.75, y: 0, width: 0.25, height: 1 });
    expect(fromSeenCrop(FULL_CROP, turned({ rotation: 270, mirrorX: true }))).toEqual(FULL_CROP);
  });

  const start = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  it("四角、四邊和整個框都可以拖，比例自由", () => {
    expect(dragCrop(start, { x: 1, y: 1 }, { x: 0.125, y: -0.25 })).toEqual({ ...start, width: 0.625, height: 0.25 });
    expect(dragCrop(start, { x: -1, y: 0 }, { x: -0.125, y: 0.5 })).toEqual({ ...start, x: 0.125, width: 0.625 });
    expect(dragCrop(start, { x: 0, y: 0 }, { x: 0.125, y: -0.125 })).toEqual({ ...start, x: 0.375, y: 0.125 });
  });

  it("不會超出畫面，也不會拖到不見", () => {
    expect(dragCrop(start, { x: 0, y: 0 }, { x: 9, y: -9 })).toEqual({ ...start, x: 0.5, y: 0 });
    expect(dragCrop(start, { x: 1, y: -1 }, { x: 9, y: -9 })).toEqual({ x: 0.25, y: 0, width: 0.75, height: 0.75 });
    const tiny = dragCrop(start, { x: -1, y: 1 }, { x: 9, y: -9 });
    expect([tiny.width > 0, tiny.height > 0, tiny.x + tiny.width]).toEqual([true, true, 0.75]);
  });
});
