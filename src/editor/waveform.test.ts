import { describe, expect, it } from "vitest";
import { waveformColumns } from "./waveform";

/** 每秒 100 點：第 1 秒音量 10、第 2 秒 200、第 3 秒 50 */
const peaks = new Uint8Array([10, 200, 50].flatMap((volume) => Array(100).fill(volume)));

describe("音軌片段的波形", () => {
  it("每一格是那段時間裡的最大音量", () => {
    expect(waveformColumns(peaks, { sourceStart: 0, duration: 3 }, 3)).toEqual([10, 200, 50]);
    expect(waveformColumns(peaks, { sourceStart: 0, duration: 3 }, 1)).toEqual([200]);
  });

  it("倒放時順序相反", () => {
    expect(waveformColumns(peaks, { sourceStart: 1, duration: 2, reversed: true }, 2)).toEqual([50, 200]);
  });

  it("只顯示片段使用的素材段落：分割後兩半接起來和原本相同", () => {
    const whole = waveformColumns(peaks, { sourceStart: 0, duration: 3 }, 12);
    const left = waveformColumns(peaks, { sourceStart: 0, duration: 1.5 }, 6);
    const right = waveformColumns(peaks, { sourceStart: 1.5, duration: 1.5 }, 6);
    expect([...left, ...right]).toEqual(whole);
    expect(right).toEqual([200, 200, 50, 50, 50, 50]);
  });

  it("放得很大、一格比一個波形點還窄時，仍然和時間對齊", () => {
    const columns = waveformColumns(peaks, { sourceStart: 0.99, duration: 0.02 }, 8);
    expect(columns).toEqual([10, 10, 10, 10, 200, 200, 200, 200]);
  });

  it("超出波形結尾的部分是無聲", () => {
    expect(waveformColumns(peaks, { sourceStart: 2, duration: 2 }, 2)).toEqual([50, 0]);
  });
});
