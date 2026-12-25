import { describe, expect, it } from "vitest";
import { playheadZoomOffset, scrollForZoom, zoomBy } from "./view";

describe("縮放倍率", () => {
  it("一格約 1.16 倍，放大再縮小回到原本的倍率", () => {
    expect(zoomBy(40, 1)).toBeCloseTo(46.47, 1);
    expect(zoomBy(40, -1)).toBeCloseTo(34.43, 1);
    expect(zoomBy(zoomBy(40, 1), -1)).toBeCloseTo(40);
  });

  it("不會超過上限 600 和下限 2", () => {
    expect(zoomBy(590, 1)).toBe(600);
    expect(zoomBy(600, 1)).toBe(600);
    expect(zoomBy(2.1, -1)).toBe(2);
    expect(zoomBy(2, -1)).toBe(2);
  });
});

describe("縮放後的捲動位置", () => {
  it("中心的時間點在畫面上的位置不變", () => {
    // 第 20 秒原本在畫面上 300 的位置；每秒 60 像素時在 1200，所以要捲到 900
    expect(scrollForZoom(20, 300, 60)).toBe(900);
  });

  it("靠近時間 0、無法維持位置時，捲到最左邊", () => {
    expect(scrollForZoom(1, 300, 60)).toBe(0);
  });
});

describe("以時間游標縮放時的中心", () => {
  it("看得到時間游標時，留在原本的位置", () => {
    expect(playheadZoomOffset(900, 700, 1000)).toBe(200);
  });

  it("看不到時間游標時，放到可見範圍的中間", () => {
    expect(playheadZoomOffset(2000, 700, 1000)).toBe(500);
    expect(playheadZoomOffset(100, 700, 1000)).toBe(500);
  });
});
