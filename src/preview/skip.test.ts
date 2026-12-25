import { describe, expect, it } from "vitest";
import { skipTarget } from "./skip";

describe("快轉/倒轉的目標時間", () => {
  it("快轉往後 5 秒，倒轉往前 5 秒", () => {
    expect(skipTarget(10, "forward", 60)).toBe(15);
    expect(skipTarget(10, "backward", 60)).toBe(5);
  });

  it("倒轉不會小於 0", () => {
    expect(skipTarget(3, "backward", 60)).toBe(0);
    expect(skipTarget(0, "backward", 60)).toBe(0);
  });

  it("快轉不會超過最後一個片段的結尾", () => {
    expect(skipTarget(58, "forward", 60)).toBe(60);
  });

  it("時間游標已經在結尾或超過結尾時，快轉不動作", () => {
    expect(skipTarget(60, "forward", 60)).toBe(60);
    expect(skipTarget(75, "forward", 60)).toBe(75);
    expect(skipTarget(4, "forward", 0)).toBe(4);
  });

  it("時間游標超過結尾時，倒轉仍是往前 5 秒", () => {
    expect(skipTarget(75, "backward", 60)).toBe(70);
  });
});
