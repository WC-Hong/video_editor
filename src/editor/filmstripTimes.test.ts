import { describe, expect, it } from "vitest";
import { filmstripTimes } from "./filmstripTimes";
import { Clip } from "./timeline";

function times(changes: Partial<Clip>, count: number): number[] {
  const clip: Clip = { id: "clip-1", type: "video", assetId: "a", start: 7, sourceStart: 0, duration: 10, ...changes };
  return filmstripTimes(clip, count).map((t) => Number(t.toFixed(3)));
}

describe("幀圖的時間點", () => {
  it("每格是它開始那一刻的畫面，相近的時間點共用同一張，精度 0.1 秒", () => {
    expect(times({ duration: 3.7 }, 3)).toEqual([0, 1.2, 2.5]);
  });

  it("不會取到片段起點之前的畫面", () => {
    // 1.04 四捨五入是 1.0，已經是分割後左半的畫面
    expect(times({ sourceStart: 1.04, duration: 5 }, 1)).toEqual([1.04]);
  });

  it("倒放時順序相反，不會取到片段結尾之後的畫面", () => {
    expect(times({ sourceStart: 1, duration: 3, reversed: true }, 3)).toEqual([3.99, 3, 2]);
    expect(times({ duration: 0.97, reversed: true }, 1)).toEqual([0.96]);
  });

  it("定鏡的每一格都是同一個畫面", () => {
    expect(times({ sourceStart: 4.27, duration: 3, freeze: 4.27 }, 3)).toEqual([4.27, 4.27, 4.27]);
  });
});
