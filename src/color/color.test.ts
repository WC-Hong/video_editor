import { describe, expect, it } from "vitest";
import { edit, redo, startHistory, undo } from "../editor/history";
import {
  Timeline,
  adjustColor,
  copySelection,
  createTimeline,
  cutSelection,
  detachAudio,
  paste,
  placeClip,
  resetColor,
  selectClip,
  splitSelection,
} from "../editor/timeline";
import { toSnapshot } from "../preview/previewClient";
import { ColorAdjustment, NO_COLOR, NO_LUT } from "./color";

/** 一條影片軌道上有兩個片段，選取第一個 */
function twoClips(): Timeline {
  const empty = createTimeline();
  const trackId = empty.tracks[0].id;
  const placed = [0, 10].reduce(
    (t, time) => placeClip(t, { id: "asset-1", duration: 5 }, { kind: "track", trackId, time }),
    empty,
  );
  return selectClip(placed, placed.tracks[0].clips[0].id);
}

const firstId = (t: Timeline) => t.tracks[0].clips[0].id;
const colors = (t: Timeline) => t.tracks.map((track) => track.clips.map((c) => c.color));
const warm = { ...NO_COLOR, temperature: 20 };

/** 第一個片段的色溫是 20 */
function adjusted(): Timeline {
  const t = twoClips();
  return adjustColor(t, firstId(t), { temperature: 20 });
}

describe("片段的色彩調整", () => {
  it("新片段沒有任何調整", () => {
    expect(colors(twoClips())).toEqual([[undefined, undefined]]);
  });

  it("只改變指定的片段和項目", () => {
    const t = adjusted();
    expect(colors(t)).toEqual([[warm, undefined]]);
    expect(colors(adjustColor(t, firstId(t), { contrast: -5 }))).toEqual([[{ ...warm, contrast: -5 }, undefined]]);
  });

  it("解除 LUT 時連強度一起清除，保留其他調整，也可以復原", () => {
    const start = adjusted();
    const lut = { lut: { path: "a.cube" }, lutEnabled: true, lutStrength: 30 };
    const applied = edit(startHistory(start), (t) => adjustColor(t, firstId(t), lut));
    const removed = edit(applied, (t) => adjustColor(t, firstId(t), NO_LUT));
    expect(colors(removed.timeline)).toEqual([[warm, undefined]]);
    expect(colors(undo(removed).timeline)).toEqual([[{ ...warm, ...lut }, undefined]]);
  });

  it("只有 LUT 的片段解除後沒有任何調整", () => {
    const t = twoClips();
    const applied = adjustColor(t, firstId(t), { lut: { path: "a.cube" }, lutEnabled: true });
    expect(colors(adjustColor(applied, firstId(t), NO_LUT))).toEqual([[undefined, undefined]]);
  });

  it("重設後沒有任何調整", () => {
    const t = adjusted();
    expect(colors(resetColor(t, firstId(t)))).toEqual([[undefined, undefined]]);
  });

  it("分割後兩半都沿用調整", () => {
    expect(colors(splitSelection(adjusted(), 2))).toEqual([[warm, warm, undefined]]);
  });

  it("複製、剪下後貼上的片段沿用調整", () => {
    const at = (t: Timeline) => ({ kind: "track" as const, trackId: t.tracks[0].id, time: 20 });
    const copied = copySelection(adjusted());
    expect(colors(paste(copied, at(copied)))).toEqual([[warm, undefined, warm]]);
    const cut = cutSelection(adjusted());
    expect(colors(paste(cut, at(cut)))).toEqual([[undefined, warm]]);
  });

  it("貼上後各自調整，不會互相影響", () => {
    const copied = copySelection(adjusted());
    const pasted = paste(copied, { kind: "track", trackId: copied.tracks[0].id, time: 20 });
    expect(colors(adjustColor(pasted, firstId(pasted), { temperature: 0, tint: 3 }))).toEqual([
      [{ ...NO_COLOR, tint: 3 }, undefined, warm],
    ]);
  });

  it("分離聲音後留在原片段，音軌片段沒有色彩調整，也不能調整", () => {
    const detached = detachAudio(adjusted(), true);
    expect(colors(detached)).toEqual([[warm, undefined], [undefined]]);
    const audio = detached.tracks[1].clips[0];
    expect(audio).not.toHaveProperty("color");
    expect(adjustColor(detached, audio.id, { tint: 5 })).toBe(detached);
  });
});

const lut = { path: "D:\\我的 LUT\\a.cube" };
const applied = { lut, lutEnabled: true };

describe("片段的 LUT", () => {
  it("新片段沒有套用 LUT，強度是 100", () => {
    expect(NO_COLOR).toMatchObject({ lut: null, lutEnabled: false, lutStrength: 100 });
  });

  it("每個片段可以使用不同的 LUT", () => {
    const t = twoClips();
    const other = { lut: { path: "D:\\b.cube" }, lutEnabled: true };
    const both = adjustColor(adjustColor(t, firstId(t), applied), t.tracks[0].clips[1].id, other);
    expect(colors(both)).toEqual([[{ ...NO_COLOR, ...applied }, { ...NO_COLOR, ...other }]]);
  });

  it("選擇 LUT、開關「套用」和調整強度都可以復原", () => {
    const steps: Partial<ColorAdjustment>[] = [applied, { lutEnabled: false }, { lutStrength: 40 }];
    const start = startHistory(twoClips());
    const all = steps.reduce((h, step) => edit(h, (t) => adjustColor(t, firstId(t), step)), start);
    expect(colors(all.timeline)[0][0]).toEqual({ ...NO_COLOR, lut, lutStrength: 40 });
    expect(colors(undo(all).timeline)[0][0]).toEqual({ ...NO_COLOR, lut });
    expect(colors(undo(undo(all)).timeline)[0][0]).toEqual({ ...NO_COLOR, ...applied });
    expect(colors(undo(undo(undo(all))).timeline)[0][0]).toBeUndefined();
  });

  it("重設會關閉 LUT，並把強度恢復成 100", () => {
    const t = twoClips();
    const strong = adjustColor(t, firstId(t), { ...applied, lutStrength: 30 });
    expect(colors(resetColor(strong, firstId(t)))).toEqual([[undefined, undefined]]);
  });

  it("只有打開「套用」時才傳給 Rust", () => {
    const asset = { id: "asset-1", path: "D:\\a.mp4", name: "", duration: 5, width: 1, height: 1, hasAudio: true, thumbnail: "" };
    const sent = (changes: Partial<ColorAdjustment>) => {
      const t = twoClips();
      return toSnapshot(adjustColor(t, firstId(t), changes), new Map([[asset.id, asset]])).tracks[0].clips[0].color;
    };
    expect(sent({ ...applied, lutStrength: 30, tint: 5 })).toEqual({
      lut: { path: lut.path, strength: 30 },
      temperature: 0,
      tint: 5,
      saturation: 0,
      exposure: 0,
      contrast: 0,
    });
    expect(sent({ lut, lutEnabled: false })?.lut).toBeNull();
    expect(sent({})).toBeUndefined();
  });
});

describe("色彩調整的復原", () => {
  it("一次修改是一步，可以復原和重做", () => {
    const t = twoClips();
    const changed = edit(startHistory(t), (t) => adjustColor(t, firstId(t), { temperature: 20 }));
    expect(changed.past).toHaveLength(1);
    expect(colors(undo(changed).timeline)).toEqual([[undefined, undefined]]);
    expect(colors(redo(undo(changed)).timeline)).toEqual([[warm, undefined]]);
  });

  it("拉回原值時不產生紀錄", () => {
    const fromZero = startHistory(twoClips());
    expect(edit(fromZero, (t) => adjustColor(t, firstId(t), { tint: 0 })).past).toEqual([]);
    const fromWarm = startHistory(adjusted());
    expect(edit(fromWarm, (t) => adjustColor(t, firstId(t), { temperature: 20 })).past).toEqual([]);
  });

  it("分離聲音後拉回原值，也不產生紀錄", () => {
    const detached = startHistory(detachAudio(adjusted(), true));
    expect(edit(detached, (t) => adjustColor(t, firstId(t), { temperature: 20 })).past).toEqual([]);
  });

  it("重設可以復原；沒有調整時重設不產生紀錄", () => {
    const reset = edit(startHistory(adjusted()), (t) => resetColor(t, firstId(t)));
    expect(colors(undo(reset).timeline)).toEqual([[warm, undefined]]);
    expect(edit(startHistory(twoClips()), (t) => resetColor(t, firstId(t))).past).toEqual([]);
  });
});
