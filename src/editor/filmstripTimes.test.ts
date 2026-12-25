import { describe, expect, it } from "vitest";
import { filmstripTime } from "./filmstripTimes";

describe("幀圖的時間點", () => {
  it("相近的時間點共用同一張，精度 0.1 秒", () => {
    expect(filmstripTime(1.23, { sourceStart: 0, duration: 10 })).toBeCloseTo(1.2);
  });

  it("不會取到片段起點之前的畫面", () => {
    // 1.04 四捨五入是 1.0，已經是分割後左半的畫面
    expect(filmstripTime(1.04, { sourceStart: 1.04, duration: 5 })).toBeCloseTo(1.04);
  });

  it("不會取到片段結尾之後的畫面", () => {
    const time = filmstripTime(0.96, { sourceStart: 0, duration: 0.97 });
    expect(time).toBeLessThan(0.97);
    expect(time).toBeGreaterThan(0.9);
  });
});
