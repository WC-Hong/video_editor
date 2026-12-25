import { describe, expect, it } from "vitest";
import { ctrlVTarget } from "./pasteTarget";
import { createTimeline, placeClip, selectClip } from "./timeline";

/** 第 2 條軌道（由上往下數）上有一個片段 */
function timelineWithClip() {
  const empty = createTimeline();
  const t = placeClip(empty, { id: "a", duration: 3 }, empty.tracks[2].id, 1);
  return { t, clipId: t.tracks[2].clips[0].id, clipTrackId: t.tracks[2].id, otherTrackId: t.tracks[0].id };
}

describe("Ctrl+V 的目標位置", () => {
  it("沒有選取片段、滑鼠也不在軌道上時，要警告「請選擇軌道」，不貼上", () => {
    const { t } = timelineWithClip();
    expect(ctrlVTarget(t, null, 7)).toEqual({ kind: "selectTrackWarning" });
  });

  it("沒有選取片段、滑鼠在軌道上時，貼在滑鼠所在的軌道和時間點", () => {
    const { t, otherTrackId } = timelineWithClip();
    expect(ctrlVTarget(t, { trackId: otherTrackId, time: 4 }, 7)).toEqual({
      kind: "paste",
      trackId: otherTrackId,
      time: 4,
    });
  });

  it("有選取片段、滑鼠在編輯區的軌道上時，貼在滑鼠所在的軌道和時間點", () => {
    const { t, clipId, otherTrackId } = timelineWithClip();
    expect(ctrlVTarget(selectClip(t, clipId), { trackId: otherTrackId, time: 4 }, 7)).toEqual({
      kind: "paste",
      trackId: otherTrackId,
      time: 4,
    });
  });

  it("有選取片段、滑鼠不在編輯區內時，貼在選取片段所在的軌道、時間游標的位置", () => {
    const { t, clipId, clipTrackId } = timelineWithClip();
    expect(ctrlVTarget(selectClip(t, clipId), null, 7)).toEqual({ kind: "paste", trackId: clipTrackId, time: 7 });
  });
});
