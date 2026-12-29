/** 編輯工具列的操作：分割、分割並刪除、定鏡、倒放、鏡像和旋轉。 */
import { describe, expect, it } from "vitest";
import { edit, startHistory, undo } from "./history";
import {
  Clip,
  Timeline,
  canDetachAudio,
  canFreeze,
  canReverse,
  canSplit,
  changeMask,
  clearSelection,
  copySelection,
  createTimeline,
  cropClip,
  detachAudio,
  insertFreeze,
  openTimeline,
  paste,
  selectClip,
  setMaskShape,
  setReversed,
  sourceTimeAt,
  split,
  splitAndDelete,
  transformClip,
} from "./timeline";
import { mirror, rotateRight } from "../shape/shape";

const HD = { width: 1920, height: 1080 };

const clip = (id: string, start: number, duration: number, change: Partial<Clip> = {}): Clip => ({
  id, type: "video", assetId: "a", start, sourceStart: 10, duration, ...change,
});

/** 由上到下的影片軌道 */
const timeline = (...tracks: Clip[][]): Timeline =>
  openTimeline(tracks.map((clips, i) => ({ id: `track-${i + 50}`, type: "video", clips })));

/** 每條軌道上每個片段的 [起點, 素材起點, 長度] */
const spans = (t: Timeline) => t.tracks.map((track) => track.clips.map((c) => [c.start, c.sourceStart, c.duration]));
const selected = (t: Timeline) => t.tracks.flatMap((track) => track.clips).find((c) => c.id === t.selectedClipId);

const look = {
  color: { lut: null, lutEnabled: false, lutStrength: 100, temperature: 9, tint: 0, saturation: 0, exposure: 0, contrast: 0 },
  transform: { x: 5, y: 6, scale: 0.5, mirrorX: false, mirrorY: true, rotation: 90 as const },
  crop: { x: 0, y: 0, width: 0.5, height: 1 },
  mask: { shape: "circle" as const, x: 0, y: 0, rotation: 0, width: 50, height: 50, feather: 0, roundness: 0 },
};

describe("分割的對象", () => {
  const layers = timeline([clip("top", 5, 5)], [clip("bottom", 0, 20)]);

  it("沒有選取時，分割時間游標上最上層的影片片段，並維持沒有選取", () => {
    const at7 = split(layers, 7);
    expect(spans(at7)).toEqual([[[5, 10, 2], [7, 12, 3]], [[0, 10, 20]]]);
    expect(at7.selectedClipId).toBeNull();
    expect(spans(split(layers, 2))).toEqual([[[5, 10, 5]], [[0, 10, 2], [2, 12, 18]]]);
  });

  it("有選取時只分割選取的片段，不在時間游標上就不能分割", () => {
    const bottom = split(selectClip(layers, "bottom"), 7);
    expect(spans(bottom)).toEqual([[[5, 10, 5]], [[0, 10, 7], [7, 17, 13]]]);
    expect(selected(bottom)?.start).toBe(7);
    expect(canSplit(selectClip(layers, "top"), 2)).toBe(false);
    expect(canSplit(layers, 2)).toBe(true);
  });

  it("沒有選取時不會分割音軌片段", () => {
    const audio = clip("audio", 0, 20, { type: "audio" });
    const t = openTimeline([{ id: "v", type: "video", clips: [] }, { id: "a", type: "audio", clips: [audio] }]);
    expect(canSplit(t, 5)).toBe(false);
    expect(split(t, 5)).toBe(t);
    expect(canSplit(selectClip(t, "audio"), 5)).toBe(true);
  });

  it("沒有片段，或任何一半短於一幀時不能分割", () => {
    expect(canSplit(createTimeline(), 0)).toBe(false);
    expect(canSplit(timeline([clip("a", 0, 5)]), 0.02)).toBe(false);
    expect(canSplit(timeline([clip("a", 0, 5)]), 4.98)).toBe(false);
  });
});

describe("分割並刪除", () => {
  const t = timeline([clip("a", 5, 5), clip("b", 10, 5)]);

  it("一次完成兩個動作，留下空白，其他片段不移動", () => {
    expect(spans(splitAndDelete(t, 7, "left"))).toEqual([[[7, 12, 3], [10, 10, 5]]]);
    expect(spans(splitAndDelete(t, 7, "right"))).toEqual([[[5, 10, 2], [10, 10, 5]]]);
  });

  it("有選取時選取留下的那一半，沒有選取時維持沒有選取", () => {
    for (const side of ["left", "right"] as const) {
      const kept = splitAndDelete(selectClip(t, "a"), 7, side);
      expect(selected(kept)?.start).toBe(side === "left" ? 7 : 5);
      expect(splitAndDelete(t, 7, side).selectedClipId).toBeNull();
    }
  });

  it("只算一步復原", () => {
    const edited = edit(startHistory(t), (t) => splitAndDelete(t, 7, "left"));
    expect(undo(edited).timeline.tracks).toEqual(t.tracks);
  });

  it("不能分割時什麼都不做", () => {
    expect(splitAndDelete(t, 5, "left")).toBe(t);
  });
});

describe("定鏡", () => {
  const t = selectClip(timeline([clip("x", 6, 1)], [clip("a", 5, 5, look), clip("b", 12, 5)]), "a");

  it("在時間游標插入 3 秒，同一條軌道後面的片段往後移，其他軌道不動", () => {
    const frozen = insertFreeze(t, 7);
    expect(spans(frozen)).toEqual([[[6, 10, 1]], [[5, 10, 2], [7, 12, 3], [10, 12, 3], [15, 10, 5]]]);
    expect(selected(frozen)).toMatchObject({ start: 7, duration: 3, freeze: 12, ...look });
    expect(undo(edit(startHistory(t), (t) => insertFreeze(t, 7))).timeline.tracks).toEqual(t.tracks);
    const ids = frozen.tracks.flatMap((track) => track.clips.map((c) => c.id));
    expect(new Set(ids).size).toBe(5);
  });

  it("沒有選取影片片段、時間游標不在裡面，或已經是定鏡時不能插入", () => {
    expect(canFreeze(clearSelection(t), 7)).toBe(false);
    expect(canFreeze(t, 11)).toBe(false);
    expect(canFreeze(t, 5)).toBe(false);
    const frozen = insertFreeze(t, 7);
    expect(canFreeze(frozen, 8)).toBe(false);
    expect(insertFreeze(frozen, 8)).toBe(frozen);
    expect(canReverse(selected(frozen)!)).toBe(false);
    expect(canDetachAudio(frozen, true)).toBe(false);
  });

  it("定鏡分割後，兩半是同一個畫面", () => {
    const halves = split(insertFreeze(t, 7), 8);
    expect(halves.tracks[1].clips.slice(1, 3).map((c) => [c.start, c.duration, c.freeze])).toEqual([[7, 1, 12], [8, 2, 12]]);
  });

  it("從倒放的片段插入時，是當下看到的畫面，本身不是倒放", () => {
    const frozen = insertFreeze(setReversed(t, "a", true, { start: 10, end: 15 }), 7);
    const { freeze, reversed, reversedRange } = selected(frozen)!;
    // 素材 10~15 秒倒著播，2 秒後是 13 秒之前的那一幀
    expect(freeze).toBeGreaterThan(12.99);
    expect(freeze).toBeLessThan(13);
    expect([reversed, reversedRange]).toEqual([undefined, undefined]);
    // 倒放檔從 15.02 秒開始，每 1/30 秒一幀：這時看到的是檔案的第 63 幀（2.1 秒），不是素材的 12.9 秒
    const longer = insertFreeze(setReversed(t, "a", true, { start: 9, end: 15.02 }), 7.1);
    expect(selected(longer)!.freeze).toBeCloseTo(15.02 - 63 / 30 - 0.0012, 6);
    // 左半是素材的 13~15 秒，右半是 10~13 秒
    expect(spans(frozen)[1].filter((_, i) => i !== 1)).toEqual([[5, 13, 2], [10, 10, 3], [15, 10, 5]]);
  });
});

describe("倒放", () => {
  const range = { start: 10, end: 15 };
  const reversed = setReversed(selectClip(timeline([clip("a", 5, 5)]), "a"), "a", true, range);

  it("分割後左半是素材較後面的部分，兩半都還是倒放", () => {
    const halves = split(reversed, 7).tracks[0].clips;
    expect(halves).toMatchObject([
      { start: 5, sourceStart: 13, duration: 2, reversed: true, reversedRange: range },
      { start: 7, sourceStart: 10, duration: 3, reversed: true, reversedRange: range },
    ]);
    expect(spans(splitAndDelete(reversed, 7, "left"))).toEqual([[[7, 10, 3]]]);
    expect(spans(splitAndDelete(reversed, 7, "right"))).toEqual([[[5, 13, 2]]]);
  });

  it("恢復正常後和原本相同", () => {
    expect(setReversed(reversed, "a", false)).toEqual(selectClip(timeline([clip("a", 5, 5)]), "a"));
  });

  it("時間點越後面，素材的時間越前面", () => {
    const [c] = reversed.tracks[0].clips;
    expect(sourceTimeAt(c, 5)).toBeCloseTo(15, 2);
    expect(sourceTimeAt(c, 9)).toBeCloseTo(11, 2);
    expect(sourceTimeAt(c, 5)).toBeLessThan(15);
  });

  it("分離聲音後，音軌片段也是倒放；之後兩邊互不影響", () => {
    const detached = detachAudio(reversed, true);
    const audio = detached.tracks[1].clips[0];
    expect(audio).toEqual({ id: audio.id, type: "audio", assetId: "a", start: 5, sourceStart: 10, duration: 5, reversed: true });
    expect(setReversed(detached, "a", false).tracks[1].clips[0]).toBe(audio);
    const normal = setReversed(detached, audio.id, false);
    expect(normal.tracks.map((t) => t.clips[0].reversed)).toEqual([true, undefined]);
    // 音軌片段不用處理，沒有範圍
    expect(setReversed(normal, audio.id, true, range).tracks[1].clips[0]).toEqual(audio);
  });
});

describe("片段的外觀", () => {
  const t = selectClip(timeline([clip("a", 0, 10, look)]), "a");
  const looks = (t: Timeline) => t.tracks[0].clips.map(({ color, transform, crop, mask }) => ({ color, transform, crop, mask }));

  it("分割、複製和貼上時一起帶走", () => {
    expect(looks(split(t, 4))).toEqual([look, look]);
    const pasted = paste(copySelection(t), { kind: "track", trackId: t.tracks[0].id, time: 20 });
    expect(looks(pasted)).toEqual([look, look]);
  });

  it("分離聲音時留在原片段", () => {
    const detached = detachAudio(t, true);
    expect(looks(detached)).toEqual([look]);
    const audio = detached.tracks[1].clips[0];
    expect(audio).toEqual({ id: audio.id, type: "audio", assetId: "a", start: 0, sourceStart: 10, duration: 10 });
    expect(transformClip(detached, audio.id, rotateRight)).toBe(detached);
  });

  it("回到預設值時不留下資料", () => {
    const plain = timeline([clip("a", 0, 10)]);
    const flipped = transformClip(plain, "a", (t) => mirror(t, "x"));
    expect(flipped.tracks[0].clips[0].transform?.mirrorX).toBe(true);
    expect(transformClip(flipped, "a", (t) => mirror(t, "x"))).toEqual(plain);
  });

  it("裁切後遮罩的數值不變，選「無」清除遮罩", () => {
    const cropped = cropClip(t, "a", { x: 0, y: 0, width: 1, height: 0.5 }, HD);
    expect(cropped.tracks[0].clips[0].mask).toEqual(look.mask);
    expect(cropped.tracks[0].clips[0].crop).toEqual({ x: 0, y: 0, width: 1, height: 0.5 });
    expect(setMaskShape(t, "a", null, HD).tracks[0].clips[0]).not.toHaveProperty("mask");
  });

  it("第一次套用遮罩依裁切後的大小；沒有遮罩時不能調整", () => {
    const plain = timeline([clip("a", 0, 10, { crop: { x: 0, y: 0, width: 0.25, height: 1 } })]);
    // 裁切後是 480×1080
    expect(setMaskShape(plain, "a", "circle", HD).tracks[0].clips[0].mask).toMatchObject({ width: 240, height: 240 });
    expect(changeMask(plain, "a", { x: 5 })).toBe(plain);
  });
});
