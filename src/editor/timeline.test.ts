import { describe, expect, it } from "vitest";
import {
  Timeline,
  addTrack,
  createTimeline,
  moveClip,
  moveClipToNewTrack,
  placeClip,
  deleteGap,
  trackGaps,
  selectClip,
  canSplitSelection,
  splitSelection,
  clearSelection,
  cutSelection,
  deleteSelection,
  copySelection,
  paste,
  timelineDuration,
} from "./timeline";

const asset = (duration: number, id = "a") => ({ id, duration });

/** 某條軌道（由上往下數）上所有片段的 [起點, 終點] */
function spans(timeline: Timeline, trackIndex: number): [number, number][] {
  return timeline.tracks[trackIndex].clips.map((c) => [c.start, c.start + c.duration]);
}

function trackId(timeline: Timeline, index: number): string {
  return timeline.tracks[index].id;
}

/** 在第 trackIndex 條軌道上依序放好這些 [起點, 長度] 的片段 */
function withClips(trackIndex: number, clips: [number, number][], timeline = createTimeline()): Timeline {
  return clips.reduce(
    (t, [start, duration]) => placeClip(t, asset(duration), trackId(t, trackIndex), start),
    timeline,
  );
}

describe("編輯區", () => {
  it("一開始有 3 條空軌道", () => {
    const timeline = createTimeline();
    expect(timeline.tracks).toHaveLength(3);
    expect(timeline.tracks.every((t) => t.clips.length === 0)).toBe(true);
  });
});

describe("放置片段", () => {
  it("放在沒有片段的地方時，片段從放下的時間點開始，長度是素材的完整長度", () => {
    const timeline = placeClip(createTimeline(), asset(4, "cat"), trackId(createTimeline(), 1), 5);
    const [clip] = timeline.tracks[1].clips;
    expect(clip).toMatchObject({ assetId: "cat", start: 5, sourceStart: 0, duration: 4 });
    expect(timeline.tracks[0].clips).toEqual([]);
    expect(timeline.tracks[2].clips).toEqual([]);
  });

  it("同一個素材放兩次，產生兩個獨立的片段", () => {
    const timeline = withClips(0, [[0, 2], [10, 2]]);
    const [a, b] = timeline.tracks[0].clips;
    expect(a.id).not.toBe(b.id);
    expect(spans(timeline, 0)).toEqual([[0, 2], [10, 12]]);
  });
});

describe("吸附規則", () => {
  it("重疊在既有片段的前段時，緊貼在它之前", () => {
    const timeline = withClips(0, [[10, 4], [8, 3]]);
    expect(spans(timeline, 0)).toEqual([[7, 10], [10, 14]]);
  });

  it("重疊在既有片段的後段時，緊貼在它之後", () => {
    const timeline = withClips(0, [[10, 4], [13, 3]]);
    expect(spans(timeline, 0)).toEqual([[10, 14], [14, 17]]);
  });

  it("前面放不下時（會超過時間 0），緊貼在後面", () => {
    const timeline = withClips(0, [[1, 4], [0.5, 3]]);
    expect(spans(timeline, 0)).toEqual([[1, 5], [5, 8]]);
  });

  it("夾在兩個片段中間放不下時，往後找第一個放得下的空白", () => {
    // 片段在 [0,4]、[5,9]、[10,11]、[20,22]；3 秒的片段放在 4.5：
    // 前後的空白都只有 1 秒，[11,20] 是第一個放得下的空白
    const timeline = withClips(0, [[0, 4], [5, 4], [10, 1], [20, 2], [4.5, 3]]);
    expect(spans(timeline, 0)).toEqual([[0, 4], [5, 9], [10, 11], [11, 14], [20, 22]]);
  });

  it("後面都沒有放得下的空白時，放在最後一個片段之後", () => {
    const timeline = withClips(0, [[0, 4], [5, 4], [10, 1], [4.5, 3]]);
    expect(spans(timeline, 0)).toEqual([[0, 4], [5, 9], [10, 11], [11, 14]]);
  });

  it("不會影響其他軌道", () => {
    const timeline = withClips(1, [[0, 4]], withClips(0, [[0, 4]]));
    expect(spans(timeline, 0)).toEqual([[0, 4]]);
    expect(spans(timeline, 1)).toEqual([[0, 4]]);
  });

  it("放到負的時間點時，從 0 開始", () => {
    expect(spans(withClips(0, [[-2, 3]]), 0)).toEqual([[0, 3]]);
  });
});

describe("時間軸總長", () => {
  it("沒有片段時是 0", () => {
    expect(timelineDuration(createTimeline())).toBe(0);
  });

  it("是所有軌道中最後一個片段的結尾", () => {
    const timeline = withClips(2, [[0, 3]], withClips(1, [[2, 3], [10, 5]], withClips(0, [[4, 2]])));
    expect(timelineDuration(timeline)).toBe(15);
  });
});

describe("移動片段", () => {
  const clipAt = (timeline: Timeline, trackIndex: number, i: number) => timeline.tracks[trackIndex].clips[i].id;

  it("在同一條軌道上往右移，與自己原本的位置重疊也不會吸附", () => {
    const t = withClips(0, [[0, 4]]);
    const moved = moveClip(t, clipAt(t, 0, 0), trackId(t, 0), 2);
    expect(spans(moved, 0)).toEqual([[2, 6]]);
  });

  it("移到會和其他片段重疊的位置時，套用吸附規則", () => {
    const t = withClips(0, [[0, 2], [10, 4]]);
    const moved = moveClip(t, clipAt(t, 0, 0), trackId(t, 0), 13);
    expect(spans(moved, 0)).toEqual([[10, 14], [14, 16]]);
  });

  it("可以換到其他軌道，片段的 id 和素材不變", () => {
    const t = withClips(2, [[0, 3]]);
    const original = t.tracks[2].clips[0];
    const moved = moveClip(t, original.id, trackId(t, 0), 5);
    expect(spans(moved, 2)).toEqual([]);
    expect(moved.tracks[0].clips).toEqual([{ ...original, start: 5 }]);
  });

  it("移到最上面那條軌道的上方時，新增一條軌道來放這個片段", () => {
    const t = withClips(1, [[0, 3]]);
    const moved = moveClipToNewTrack(t, clipAt(t, 1, 0), 4);
    expect(moved.tracks).toHaveLength(4);
    expect(spans(moved, 0)).toEqual([[4, 7]]);
    expect(moved.tracks.slice(1).map((tr) => tr.id)).toEqual(t.tracks.map((tr) => tr.id));
    expect(spans(moved, 2)).toEqual([]);
  });

  it("找不到片段時不改變狀態", () => {
    const t = withClips(0, [[0, 3]]);
    expect(moveClip(t, "nope", trackId(t, 0), 5)).toBe(t);
  });
});

describe("新增軌道", () => {
  it("在最上方新增一條空軌道，原本的軌道不變", () => {
    const t = withClips(0, [[0, 3]]);
    const added = addTrack(t);
    expect(added.tracks).toHaveLength(4);
    expect(added.tracks[0].clips).toEqual([]);
    expect(added.tracks.slice(1)).toEqual(t.tracks);
  });
});

describe("空白", () => {
  it("第一個片段之前和兩個片段之間是空白，最後一個片段之後不算", () => {
    const t = withClips(0, [[2, 2], [6, 2], [8, 1]]);
    expect(trackGaps(t.tracks[0])).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 6 },
    ]);
  });

  it("沒有片段的軌道沒有空白", () => {
    expect(trackGaps(createTimeline().tracks[0])).toEqual([]);
  });

  it("刪除第一個片段之前的空白，所有片段往前移動空白的長度", () => {
    const t = withClips(0, [[2, 2], [6, 2]]);
    expect(spans(deleteGap(t, trackId(t, 0), 0), 0)).toEqual([[0, 2], [4, 6]]);
  });

  it("刪除片段之間的空白，空白之後的片段全部往前移動，之前的不動", () => {
    const t = withClips(0, [[0, 2], [5, 1], [6, 2], [10, 1]]);
    expect(spans(deleteGap(t, trackId(t, 0), 2), 0)).toEqual([[0, 2], [2, 3], [3, 5], [7, 8]]);
  });

  it("其他軌道不受影響", () => {
    const t = withClips(1, [[3, 2]], withClips(0, [[3, 2]]));
    const after = deleteGap(t, trackId(t, 0), 0);
    expect(spans(after, 0)).toEqual([[0, 2]]);
    expect(after.tracks[1]).toBe(t.tracks[1]);
  });

  it("指定的位置不是空白時不改變狀態", () => {
    const t = withClips(0, [[2, 2]]);
    expect(deleteGap(t, trackId(t, 0), 3)).toBe(t);
  });
});

describe("選取", () => {
  it("一開始沒有選取；選取一個片段會取代之前的選取；可以取消選取", () => {
    const t = withClips(0, [[0, 2], [5, 2]]);
    expect(t.selectedClipId).toBeNull();
    const [a, b] = t.tracks[0].clips;
    expect(selectClip(t, a.id).selectedClipId).toBe(a.id);
    expect(selectClip(selectClip(t, a.id), b.id).selectedClipId).toBe(b.id);
    expect(clearSelection(selectClip(t, a.id)).selectedClipId).toBeNull();
  });
});

describe("剪下、複製、貼上", () => {
  /** 第 0 條軌道上有 [0,2]、[3,5]、[8,10]，選取中間那個 */
  function withSelection(): Timeline {
    const t = withClips(0, [[0, 2], [3, 2], [8, 2]]);
    return selectClip(t, t.tracks[0].clips[1].id);
  }

  it("剪下後，原位置留下空白，其他片段不往前合併", () => {
    const t = withSelection();
    const cut = cutSelection(t);
    expect(spans(cut, 0)).toEqual([[0, 2], [8, 10]]);
    expect(cut.clipboard).toEqual({ clip: t.tracks[0].clips[1], source: "cut" });
    expect(cut.selectedClipId).toBeNull();
  });

  it("複製後，片段留在原位，剪貼簿放著它的複本", () => {
    const t = withSelection();
    const copied = copySelection(t);
    expect(spans(copied, 0)).toEqual(spans(t, 0));
    expect(copied.clipboard).toEqual({ clip: t.tracks[0].clips[1], source: "copy" });
  });

  it("剪下的片段只能貼上一次", () => {
    const cut = cutSelection(withSelection());
    const pasted = paste(cut, trackId(cut, 1), 4);
    expect(spans(pasted, 1)).toEqual([[4, 6]]);
    expect(pasted.clipboard).toBeNull();
    expect(paste(pasted, trackId(pasted, 1), 20)).toBe(pasted);
  });

  it("複製的片段可以貼上多次，每次都是新的片段", () => {
    const t = withSelection();
    const copied = copySelection(t);
    const once = paste(copied, trackId(copied, 1), 0);
    const twice = paste(once, trackId(once, 1), 10);
    expect(spans(twice, 1)).toEqual([[0, 2], [10, 12]]);
    expect(spans(twice, 0)).toEqual(spans(t, 0));
    const ids = twice.tracks.flatMap((tr) => tr.clips.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(twice.tracks[1].clips.every((c) => c.assetId === t.tracks[0].clips[1].assetId)).toBe(true);
  });

  it("貼上的片段會被選取", () => {
    const copied = copySelection(withSelection());
    const pasted = paste(copied, trackId(copied, 2), 0);
    expect(pasted.selectedClipId).toBe(pasted.tracks[2].clips[0].id);
  });

  it("貼上的位置會重疊時，套用吸附規則", () => {
    const copied = copySelection(withSelection());
    // 2 秒的片段貼在 8.5，和 [8,10] 重疊在後段 → 緊貼在 10 之後
    expect(spans(paste(copied, trackId(copied, 0), 8.5), 0)).toEqual([[0, 2], [3, 5], [8, 10], [10, 12]]);
  });

  it("新的剪下或複製會取代剪貼簿的內容", () => {
    const t = withClips(0, [[5, 3]], withSelection());
    const first = t.tracks[0].clips[1];
    const second = t.tracks[0].clips.find((c) => c.duration === 3)!;
    const replaced = copySelection(selectClip(copySelection(selectClip(t, first.id)), second.id));
    expect(replaced.clipboard).toEqual({ clip: second, source: "copy" });
  });

  it("剪貼簿是空的時候，貼上不改變狀態", () => {
    const t = withSelection();
    expect(paste(t, trackId(t, 1), 0)).toBe(t);
  });

  it("沒有選取片段時，剪下和複製什麼都不做", () => {
    const t = withClips(0, [[0, 2]]);
    expect(cutSelection(t)).toBe(t);
    expect(copySelection(t)).toBe(t);
  });
});

describe("刪除片段", () => {
  const three = () => withClips(1, [[0, 2], [2, 3], [5, 1]], withClips(0, [[1, 2]]));
  const selectMiddle = (t: Timeline) => selectClip(t, t.tracks[1].clips[1].id);

  it("移除選取的片段，原位置留下空白，其他片段和其他軌道不變", () => {
    const before = selectMiddle(three());
    const after = deleteSelection(before);
    expect(spans(after, 1)).toEqual([[0, 2], [5, 6]]);
    expect(trackGaps(after.tracks[1])).toEqual([{ start: 2, end: 5 }]);
    expect(after.tracks[0]).toEqual(before.tracks[0]);
    expect(after.tracks[2]).toEqual(before.tracks[2]);
  });

  it("刪除後沒有選取任何片段", () => {
    expect(deleteSelection(selectMiddle(three())).selectedClipId).toBeNull();
  });

  it("剪貼簿不變，仍可以貼上之前複製的片段", () => {
    const t = three();
    const copied = copySelection(selectClip(t, t.tracks[0].clips[0].id));
    const deleted = deleteSelection(selectMiddle(copied));
    expect(deleted.clipboard).toEqual(copied.clipboard);
    expect(spans(paste(deleted, trackId(deleted, 2), 7), 2)).toEqual([[7, 9]]);
  });

  it("沒有選取片段時，狀態不變", () => {
    const t = three();
    expect(deleteSelection(t)).toBe(t);
  });
});

describe("分割片段", () => {
  /** 第 0 條軌道上一個 [10, 16) 的片段，已選取 */
  const selected = () => {
    const t = withClips(0, [[10, 6]]);
    return selectClip(t, t.tracks[0].clips[0].id);
  };
  const parts = (t: Timeline) => t.tracks[0].clips.map((c) => [c.start, c.duration, c.sourceStart]);

  it("在時間點切成緊貼的兩半，各自對應素材的連續段落", () => {
    expect(parts(splitSelection(selected(), 12))).toEqual([
      [10, 2, 0],
      [12, 4, 2],
    ]);
  });

  it("兩半是同一個素材的兩個獨立片段，分割後選中右半", () => {
    const t = splitSelection(selected(), 12);
    const [left, right] = t.tracks[0].clips;
    expect(left.assetId).toBe(right.assetId);
    expect(left.id).not.toBe(right.id);
    expect(t.selectedClipId).toBe(right.id);
  });

  it("可以連續分割：再切一次時切的是右半", () => {
    expect(parts(splitSelection(splitSelection(selected(), 12), 15))).toEqual([
      [10, 2, 0],
      [12, 3, 2],
      [15, 1, 5],
    ]);
  });

  it("其他片段、其他軌道和剪貼簿不變", () => {
    const base = withClips(1, [[11, 3]], withClips(0, [[10, 6], [16, 2]]));
    const before = copySelection(selectClip(base, base.tracks[0].clips[0].id));
    const after = splitSelection(before, 12);
    expect(after.tracks[0].clips[2]).toEqual(before.tracks[0].clips[1]);
    expect(after.tracks[1]).toEqual(before.tracks[1]);
    expect(after.clipboard).toEqual(before.clipboard);
  });

  it("每一半剛好 1/30 秒時可以分割", () => {
    expect(splitSelection(selected(), 10 + 1 / 30).tracks[0].clips).toHaveLength(2);
    expect(splitSelection(selected(), 16 - 1 / 30).tracks[0].clips).toHaveLength(2);
  });

  it.each([
    ["片段之前", 9],
    ["片段之後", 17],
    ["左邊緣", 10],
    ["右邊緣", 16],
    ["左半太短", 10.03],
    ["右半太短", 15.97],
  ])("時間點在%s時不動作", (_name, time) => {
    const t = selected();
    expect(canSplitSelection(t, time)).toBe(false);
    expect(splitSelection(t, time)).toBe(t);
  });

  it("沒有選取片段時不動作", () => {
    const t = clearSelection(selected());
    expect(canSplitSelection(t, 12)).toBe(false);
    expect(splitSelection(t, 12)).toBe(t);
  });
});
