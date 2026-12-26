import { describe, expect, it } from "vitest";
import { trackEdge } from "./layout";

describe("軌道的上緣和下緣", () => {
  it("離邊緣 1/4 高度以內算邊緣，其他是軌道中間", () => {
    expect(trackEdge(0, 64)).toBe("above");
    expect(trackEdge(15, 64)).toBe("above");
    expect(trackEdge(17, 64)).toBeUndefined();
    expect(trackEdge(47, 64)).toBeUndefined();
    expect(trackEdge(49, 64)).toBe("below");
    expect(trackEdge(63, 64)).toBe("below");
  });

  it("矮的軌道邊緣也跟著變窄", () => {
    expect(trackEdge(7, 32)).toBe("above");
    expect(trackEdge(16, 32)).toBeUndefined();
    expect(trackEdge(25, 32)).toBe("below");
  });
});
