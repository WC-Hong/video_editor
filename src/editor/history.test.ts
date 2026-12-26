import { describe, expect, it } from "vitest";
import { History, edit, redo, startHistory, undo } from "./history";
import {
  Timeline,
  copySelection,
  createTimeline,
  cutSelection,
  deleteGap,
  deleteSelection,
  moveClip,
  paste,
  placeClip,
  selectClip,
  splitSelection,
} from "./timeline";

const place = (time: number, duration = 2) => (t: Timeline) =>
  placeClip(t, { id: "a", duration }, { kind: "track", trackId: t.tracks[0].id, time });
const firstClipId = (t: Timeline) => t.tracks[0].clips[0].id;
const selectFirst = (t: Timeline) => selectClip(t, firstClipId(t));

/** 一條軌道上有 [3,5]、[10,12]，已選取第一個片段，還沒有任何紀錄 */
function start(): History {
  return startHistory(selectFirst([place(3), place(10)].reduce((t, update) => update(t), createTimeline())));
}

function undoAll(history: History): History {
  const next = undo(history);
  return next === history ? history : undoAll(next);
}

describe("復原與重做", () => {
  it.each<[string, (t: Timeline) => Timeline]>([
    ["放入", place(20)],
    ["放入並新增軌道", (t) => placeClip(t, { id: "a", duration: 1 }, { kind: "aboveTop", time: 0 })],
    ["移動", (t) => moveClip(t, firstClipId(t), { kind: "track", trackId: t.tracks[0].id, time: 6 })],
    ["移動並新增軌道", (t) => moveClip(t, firstClipId(t), { kind: "aboveTop", time: 6 })],
    ["剪下", cutSelection],
    ["刪除", deleteSelection],
    ["分割", (t) => splitSelection(t, 4)],
    ["刪除空白", (t) => deleteGap(t, t.tracks[0].id, 0)],
    ["貼上", (t) => paste(copySelection(t), { kind: "track", trackId: t.tracks[0].id, time: 30 })],
  ])("可以復原和重做：%s", (_name, update) => {
    const before = start();
    const after = edit(before, update);
    expect(after.timeline.tracks).not.toEqual(before.timeline.tracks);
    const undone = undo(after);
    expect(undone.timeline.tracks).toEqual(before.timeline.tracks);
    expect(redo(undone).timeline.tracks).toEqual(after.timeline.tracks);
  });

  it("一次復原一步，依照相反的順序", () => {
    let h = startHistory(createTimeline());
    const states = [h.timeline.tracks];
    for (const time of [0, 5, 10]) {
      h = edit(h, place(time));
      states.push(h.timeline.tracks);
    }
    for (const tracks of states.slice(0, -1).reverse()) {
      h = undo(h);
      expect(h.timeline.tracks).toEqual(tracks);
    }
  });

  it("沒有可以復原或重做的步驟時，狀態不變", () => {
    const h = start();
    expect(undo(h)).toBe(h);
    expect(redo(h)).toBe(h);
  });

  it("選取和剪貼簿不產生紀錄，也不清空可以重做的步驟", () => {
    const undone = undo(edit(start(), place(20)));
    const changed = edit(edit(undone, copySelection), (t) => selectClip(t, t.tracks[0].clips[1].id));
    expect(undo(changed)).toBe(changed);
    expect(redo(changed).timeline.tracks[0].clips).toHaveLength(3);
  });

  it("剪貼簿不受復原影響", () => {
    const copied = edit(edit(start(), place(20)), copySelection);
    expect(undo(copied).timeline.clipboard).toEqual(copied.timeline.clipboard);
    const cut = edit(start(), cutSelection);
    expect(undo(cut).timeline.clipboard).toEqual(cut.timeline.clipboard);
  });

  it("沒有改變任何內容的操作不產生紀錄", () => {
    const h = start();
    const moved = edit(h, (t) => moveClip(t, firstClipId(t), { kind: "track", trackId: t.tracks[0].id, time: 3 }));
    expect(undo(moved)).toBe(moved);
  });

  it("最多保留 100 步", () => {
    let h = startHistory(createTimeline());
    for (let i = 0; i < 103; i++) h = edit(h, place(i * 10));
    expect(undoAll(h).timeline.tracks[0].clips).toHaveLength(3);
  });

  it("復原後做了新的編輯，就不能再重做", () => {
    const edited = edit(undo(edit(start(), place(20))), place(40));
    expect(redo(edited)).toBe(edited);
  });

  it("復原後產生的片段，id 不會和可以重做的步驟重複", () => {
    const placed = edit(start(), place(20));
    const again = edit(undo(placed), place(20));
    expect(again.timeline.tracks[0].clips[2].id).not.toBe(placed.timeline.tracks[0].clips[2].id);
  });

  it("選取的片段復原或重做後還在時保留選取，不存在時取消選取", () => {
    const deleted = edit(start(), deleteSelection);
    const placed = edit(start(), place(20));
    const selectLast = (t: Timeline) => selectClip(t, t.tracks[0].clips[2].id);
    expect(undo(edit(placed, selectLast)).timeline.selectedClipId).toBeNull();
    expect(undo(placed).timeline.selectedClipId).toBe(placed.timeline.selectedClipId);
    // 復原刪除、選取它，再重做刪除
    expect(redo(edit(undo(deleted), selectFirst)).timeline.selectedClipId).toBeNull();
  });

  it("重新開始後，之前的紀錄都清空", () => {
    const h = startHistory(edit(start(), place(20)).timeline);
    expect(undo(h)).toBe(h);
  });
});
