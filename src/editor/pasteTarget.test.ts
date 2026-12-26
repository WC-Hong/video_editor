import { describe, expect, it } from "vitest";
import { ctrlVTarget } from "./pasteTarget";
import { createTimeline, placeClip, selectClip } from "./timeline";

/** 兩條軌道，各有一個片段 */
function timelineWithClip() {
  const asset = { id: "a", duration: 3 };
  const empty = createTimeline();
  const one = placeClip(empty, asset, { kind: "track", trackId: empty.tracks[0].id, time: 1 });
  const t = placeClip(one, asset, { kind: "aboveTop", time: 1 });
  return { t, clipId: t.tracks[1].clips[0].id, clipTrackId: t.tracks[1].id, otherTrackId: t.tracks[0].id };
}

describe("Ctrl+V 的目標位置", () => {
  it("沒有選取片段、滑鼠也不在軌道上時，要警告「請選擇軌道」，不貼上", () => {
    const { t } = timelineWithClip();
    expect(ctrlVTarget(t, null, 7)).toEqual({ kind: "selectTrackWarning" });
  });

  it("沒有選取片段、滑鼠在軌道上時，貼在滑鼠所在的軌道和時間點", () => {
    const { t, otherTrackId } = timelineWithClip();
    expect(ctrlVTarget(t, { kind: "track", trackId: otherTrackId, time: 4, edge: "above" }, 7)).toEqual({
      kind: "paste",
      target: { kind: "track", trackId: otherTrackId, time: 4 },
    });
  });

  it("有選取片段、滑鼠在編輯區的軌道上時，貼在滑鼠所在的軌道和時間點", () => {
    const { t, clipId, otherTrackId } = timelineWithClip();
    expect(ctrlVTarget(selectClip(t, clipId), { kind: "track", trackId: otherTrackId, time: 4, edge: "above" }, 7)).toEqual({
      kind: "paste",
      target: { kind: "track", trackId: otherTrackId, time: 4 },
    });
  });

  it("滑鼠在所有軌道下方的空白處時，貼在空白處的時間點，不論有沒有選取片段", () => {
    const { t, clipId } = timelineWithClip();
    const blank = { kind: "belowBottom", time: 4 } as const;
    expect(ctrlVTarget(t, blank, 7)).toEqual({ kind: "paste", target: blank });
    expect(ctrlVTarget(selectClip(t, clipId), blank, 7)).toEqual({ kind: "paste", target: blank });
  });

  it("有選取片段、滑鼠不在編輯區內時，貼在選取片段所在的軌道、時間游標的位置", () => {
    const { t, clipId, clipTrackId } = timelineWithClip();
    expect(ctrlVTarget(selectClip(t, clipId), null, 7)).toEqual({
      kind: "paste",
      target: { kind: "track", trackId: clipTrackId, time: 7 },
    });
  });
});
