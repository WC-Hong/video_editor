import { describe, expect, it } from "vitest";
import { Clip, Track } from "../editor/timeline";
import { Asset } from "../library/asset";
import { rangesNeeded } from "./reverseRange";

const asset = (id: string, missing?: Asset["missing"]): Asset => ({
  id,
  path: `D:\\${id}.mp4`,
  name: `${id}.mp4`,
  duration: 20,
  width: 1920,
  height: 1080,
  hasAudio: true,
  thumbnail: "",
  missing,
});
const assets = new Map([asset("a"), asset("b"), asset("gone", { relativeTarget: null })].map((a) => [a.id, a]));

const clip = (id: string, changes: Partial<Clip>): Clip => ({
  id,
  type: "video",
  assetId: "a",
  start: 0,
  sourceStart: 2,
  duration: 3,
  reversed: true,
  ...changes,
});
const track = (type: Track["type"], clips: Clip[]): Track => ({ id: `track-${type}`, type, clips });

describe("開啟專案時需要哪些倒放檔", () => {
  it("分割後的兩半使用同一個，只列一次", () => {
    const reversedRange = { start: 2, end: 8 };
    const clips = [
      clip("1", { sourceStart: 5, reversedRange }),
      clip("2", { sourceStart: 2, reversedRange }),
      clip("3", { assetId: "b", reversedRange: { start: 0, end: 1 } }),
    ];
    expect(rangesNeeded([track("video", clips)], assets)).toEqual([
      { path: "D:\\a.mp4", start: 2, end: 8 },
      { path: "D:\\b.mp4", start: 0, end: 1 },
    ]);
  });

  it("沒有倒放、音軌片段和素材遺失的都不需要", () => {
    const video = [clip("1", { reversed: undefined }), clip("2", { assetId: "gone" })];
    expect(rangesNeeded([track("video", video), track("audio", [clip("3", { type: "audio" })])], assets)).toEqual([]);
  });
});
