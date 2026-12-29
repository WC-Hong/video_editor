import { describe, expect, it } from "vitest";
import { ColorAdjustment, NO_COLOR } from "../color/color";
import { Clip, Timeline, createTimeline } from "../editor/timeline";
import { Asset } from "../library/asset";
import { exportWarnings, filesUsed } from "./exportWarnings";

const asset = (id: string, missing = false): Asset => ({
  id,
  path: `D:\\素材\\${id}.mp4`,
  name: `${id}.mp4`,
  duration: 10,
  width: 64,
  height: 36,
  hasAudio: true,
  thumbnail: "",
  ...(missing && { missing: { relativeTarget: null } }),
});

const clip = (assetId: string, start: number, color?: Partial<ColorAdjustment>): Clip => ({
  id: `clip-${assetId}-${start}`,
  type: "video",
  assetId,
  start,
  sourceStart: 0,
  duration: 5,
  ...(color && { color: { ...NO_COLOR, ...color } }),
});

const timelineOf = (...clips: Clip[]): Timeline => {
  const timeline = createTimeline();
  return { ...timeline, tracks: [{ id: "track-1", type: "video", clips }] };
};

const LUT = { path: "D:\\LUT\\a.cube" };
const input = { assets: [asset("a"), asset("b")], gone: [] as string[], replaces: false };

describe("匯出前的提醒", () => {
  it("一切正常時沒有提醒", () => {
    const timeline = timelineOf(clip("a", 0, { lut: LUT, lutEnabled: true }));
    expect(exportWarnings({ ...input, timeline })).toEqual([]);
  });

  it("已有同名檔案時，提醒會取代它", () => {
    const warnings = exportWarnings({ ...input, timeline: timelineOf(clip("a", 0)), replaces: true });
    expect(warnings).toEqual([{ message: "會取代現有檔案", items: [] }]);
  });

  it("列出使用遺失的素材的每一段", () => {
    const timeline = timelineOf(clip("a", 0), clip("b", 5), clip("b", 3725));
    const warnings = exportWarnings({ ...input, assets: [asset("a"), asset("b", true)], timeline });
    expect(warnings).toEqual([
      {
        message: "找不到這些片段的素材，這幾段會是黑屏、無聲",
        items: ["b.mp4（00:05～00:10）", "b.mp4（1:02:05～1:02:10）"],
      },
    ]);
  });

  it("開啟專案後才不見的素材也要提醒", () => {
    const timeline = timelineOf(clip("a", 0));
    const warnings = exportWarnings({ ...input, gone: [asset("a").path], timeline });
    expect(warnings.map((w) => w.items)).toEqual([["a.mp4（00:00～00:05）"]]);
  });

  it("沒有放到軌道上的遺失的素材不用提醒", () => {
    const assets = [asset("a"), asset("b", true)];
    expect(exportWarnings({ ...input, assets, timeline: timelineOf(clip("a", 0)) })).toEqual([]);
  });

  it("提醒找不到的 LUT：開啟專案時就找不到的，和正在使用但後來不見的，同一個只列一次", () => {
    const timeline = timelineOf(
      clip("a", 0, { lut: { path: "D:\\LUT\\舊的.cube", missing: { relativeTarget: null } } }),
      clip("a", 5, { lut: LUT, lutEnabled: true }),
      clip("a", 10, { lut: { path: "d:\\lut\\A.cube" }, lutEnabled: true }),
    );
    expect(exportWarnings({ ...input, gone: [LUT.path, "d:\\lut\\A.cube"], timeline })).toEqual([
      { message: "找不到這些 LUT，使用它們的片段不會套用", items: ["舊的.cube", "a.cube"] },
    ]);
  });

  it("沒有套用的 LUT 不見時不影響匯出，不用提醒", () => {
    const timeline = timelineOf(clip("a", 0, { lut: LUT, lutEnabled: false }));
    expect(exportWarnings({ ...input, gone: [LUT.path], timeline })).toEqual([]);
  });
});

describe("匯出會用到的檔案", () => {
  it("是片段的素材和套用的 LUT，不重複，也不包括已經知道遺失的", () => {
    const timeline = timelineOf(
      clip("a", 0, { lut: LUT, lutEnabled: true }),
      clip("a", 5, { lut: LUT, lutEnabled: true }),
      clip("a", 10, { lut: { path: "D:\\沒套用.cube" } }),
      clip("b", 15),
    );
    const assets = [asset("a"), asset("b", true), asset("c")];
    expect(filesUsed(timeline, assets)).toEqual([asset("a").path, LUT.path]);
  });
});
