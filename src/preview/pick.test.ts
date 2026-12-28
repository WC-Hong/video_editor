import { describe, expect, it } from "vitest";
import { Clip, openTimeline } from "../editor/timeline";
import { NO_TRANSFORM } from "../shape/shape";
import { clipAtPoint, showUncropped } from "./pick";

const clip = (id: string, change: Partial<Clip> = {}): Clip => ({
  id, type: "video", assetId: "hd", start: 0, sourceStart: 0, duration: 10, ...change,
});
const timeline = (...clips: Clip[]) =>
  openTimeline(clips.map((c, i) => ({ id: `track-${i + 9}`, type: c.type, clips: [c] })));
const sizeOf = (id: string) => ({ width: id === "narrow" ? 540 : 1920, height: 1080, missing: id === "gone" });
const quarter = { ...NO_TRANSFORM, x: 480, y: 270, scale: 0.5 };
const center = { x: 0, y: 0 };

describe("點擊畫面選到哪個片段", () => {
  const at = (point: { x: number; y: number }, ...clips: Clip[]) => clipAtPoint(timeline(...clips), 5, point, sizeOf)?.id;

  it("是滑鼠位置最上層看得到的片段", () => {
    const layers = [clip("top", { transform: quarter }), clip("bottom")];
    expect(at({ x: 500, y: 300 }, ...layers)).toBe("top");
    expect(at({ x: -500, y: 300 }, ...layers)).toBe("bottom");
  });

  it("沒有畫面的地方不算：補邊、裁切掉的部分和遮罩外面", () => {
    expect(at({ x: 300, y: 0 }, clip("a", { assetId: "narrow" }))).toBeUndefined();
    const crop = { x: 0, y: 0, width: 0.5, height: 1 };
    expect(at({ x: 500, y: 0 }, clip("a", { crop }), clip("b"))).toBe("b");
    const mask = { shape: "circle" as const, x: 0, y: 0, rotation: 0, width: 200, height: 200, feather: 0, roundness: 0 };
    expect(at({ x: 90, y: 90 }, clip("a", { mask }), clip("b"))).toBe("b");
    expect(at({ x: 60, y: 60 }, clip("a", { mask }), clip("b"))).toBe("a");
  });

  it("不在時間游標上的片段和音軌片段不算", () => {
    expect(at(center, clip("a", { start: 6 }), clip("b", { duration: 5 }), clip("c", { type: "audio" }))).toBeUndefined();
  });

  it("遺失的素材是黑屏，蓋住整個畫面", () => {
    expect(at({ x: -500, y: 0 }, clip("a", { assetId: "gone", transform: quarter }), clip("b"))).toBe("a");
  });
});

describe("裁切時的預覽", () => {
  it("顯示完整畫面，沒有遮罩，並隱藏上面的軌道", () => {
    const crop = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
    const mask = { shape: "star" as const, x: 0, y: 0, rotation: 0, width: 9, height: 9, feather: 0, roundness: 0 };
    const cropped = clip("b", { crop, mask, transform: { ...NO_TRANSFORM, x: 480, y: 270 } });
    const shown = showUncropped(timeline(clip("a"), cropped, clip("c")), "b", sizeOf("hd"));
    expect(shown.tracks.map((t) => t.clips[0])).toEqual([clip("b", { transform: NO_TRANSFORM }), clip("c")]);
  });
});
