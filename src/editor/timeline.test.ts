import { describe, expect, it } from "vitest";
import {
  ClipType,
  Target,
  Timeline,
  createTimeline,
  moveClip,
  placeClip,
  deleteGap,
  trackGaps,
  trackLabel,
  selectClip,
  canDetachAudio,
  canSplitSelection,
  detachAudio,
  splitSelection,
  clearSelection,
  cutSelection,
  deleteSelection,
  copySelection,
  paste,
  timelineDuration,
} from "./timeline";

const asset = (duration: number, id = "a") => ({ id, duration });

type Spans = [number, number][];

/** 某條軌道（由上往下數）上所有片段的 [起點, 終點] */
function spans(timeline: Timeline, trackIndex: number): Spans {
  return timeline.tracks[trackIndex].clips.map((c) => [c.start, c.start + c.duration]);
}

/** 所有軌道由上到下的種類和片段的 [起點, 終點] */
function layout(timeline: Timeline): [string, Spans][] {
  return timeline.tracks.map((t, i) => [t.type, spans(timeline, i)]);
}

/** 第 index 條軌道（由上往下數）的時間點；有 edge 時是那條軌道的上緣或下緣 */
function on(timeline: Timeline, index: number, time: number, edge?: "above" | "below"): Target {
  return { kind: "track", trackId: timeline.tracks[index].id, time, edge };
}

/** 由上到下列出每條軌道的種類和片段的 [起點, 長度] */
function timelineOf(...tracks: [ClipType, Spans][]): Timeline {
  let nextId = 1;
  return {
    ...createTimeline(),
    tracks: tracks.map(([type, clips]) => ({
      id: `track-${nextId++}`,
      type,
      clips: clips.map(([start, duration]) => ({
        id: `clip-${nextId++}`,
        type,
        assetId: "a",
        start,
        sourceStart: 0,
        duration,
      })),
    })),
    nextId,
  };
}

/** 在唯一的影片軌道上依序放好這些 [起點, 長度] 的片段 */
function withClips(clips: Spans): Timeline {
  return clips.reduce((t, [start, duration]) => placeClip(t, asset(duration), on(t, 0, start)), createTimeline());
}

const clipId = (timeline: Timeline, trackIndex: number, i = 0) => timeline.tracks[trackIndex].clips[i].id;

describe("編輯區", () => {
  it("一開始只有 1 條空的影片軌道", () => {
    expect(layout(createTimeline())).toEqual([["video", []]]);
  });

  it("影片軌道由下到上是 V1、V2，聲音軌道由上到下是 A1、A2", () => {
    const t = timelineOf(["video", [[0, 1]]], ["video", [[0, 1]]], ["audio", [[0, 1]]], ["audio", [[0, 1]]]);
    expect(t.tracks.map((track) => trackLabel(t, track))).toEqual(["V2", "V1", "A1", "A2"]);
  });
});

describe("放置片段", () => {
  it("放在沒有片段的地方時，片段從放下的時間點開始，長度是素材的完整長度", () => {
    const empty = createTimeline();
    const timeline = placeClip(empty, asset(4, "cat"), on(empty, 0, 5));
    expect(timeline.tracks).toHaveLength(1);
    expect(timeline.tracks[0].clips).toMatchObject([
      { type: "video", assetId: "cat", start: 5, sourceStart: 0, duration: 4 },
    ]);
  });

  it("同一個素材放兩次，產生兩個獨立的片段", () => {
    const timeline = withClips([[0, 2], [10, 2]]);
    expect(clipId(timeline, 0, 0)).not.toBe(clipId(timeline, 0, 1));
    expect(spans(timeline, 0)).toEqual([[0, 2], [10, 12]]);
  });
});

describe("新增軌道", () => {
  const two = () => timelineOf(["video", [[0, 1]]], ["video", [[0, 2]]]);

  it.each([
    ["最上面的上緣", 0, "above", 0],
    ["兩條之間（上面那條的下緣）", 0, "below", 1],
    ["兩條之間（下面那條的上緣）", 1, "above", 1],
    ["最下面的下緣", 1, "below", 2],
  ] as const)("素材放在%s時，在那個位置新增影片軌道並放入", (_name, index, edge, inserted) => {
    const t = two();
    const placed = placeClip(t, asset(5), on(t, index, 3, edge));
    expect(placed.tracks).toHaveLength(3);
    expect(placed.tracks[inserted]).toMatchObject({ type: "video", clips: [{ start: 3, duration: 5 }] });
    expect(placed.tracks.filter((_, i) => i !== inserted)).toEqual(t.tracks);
  });

  it("片段移到軌道邊緣時，在那個位置新增軌道，其他片段不變", () => {
    const t = timelineOf(["video", [[0, 1], [5, 1]]], ["video", [[0, 2]]]);
    const moved = moveClip(t, clipId(t, 0, 0), on(t, 1, 3, "below"));
    expect(layout(moved)).toEqual([
      ["video", [[5, 6]]],
      ["video", [[0, 2]]],
      ["video", [[3, 4]]],
    ]);
  });

  it("移到最上面那條軌道的上方時，新增一條軌道來放這個片段", () => {
    const t = timelineOf(["video", [[0, 1]]], ["video", [[0, 2], [5, 1]]]);
    const moved = moveClip(t, clipId(t, 1, 0), { kind: "aboveTop", time: 4 });
    expect(layout(moved)).toEqual([
      ["video", [[4, 6]]],
      ["video", [[0, 1]]],
      ["video", [[5, 6]]],
    ]);
  });

  it("唯一的片段移到自己軌道的邊緣時，等於留在同一條軌道", () => {
    const t = two();
    const moved = moveClip(t, clipId(t, 0), on(t, 1, 7, "above"));
    expect(moved.tracks.map((track) => track.id)).toEqual(t.tracks.map((track) => track.id));
    expect(layout(moved)).toEqual([["video", [[7, 8]]], ["video", [[0, 2]]]]);
  });

  it("最上面軌道唯一的片段移到所有軌道的上方時，等於留在同一條軌道", () => {
    const t = two();
    const moved = moveClip(t, clipId(t, 0), { kind: "aboveTop", time: 0 });
    expect(moved.tracks).toEqual(t.tracks);
  });

  it("新的影片軌道一定在聲音軌道上方", () => {
    const t = timelineOf(["video", [[0, 1]]], ["audio", [[0, 1]]]);
    const placed = placeClip(t, asset(5), on(t, 0, 3, "below"));
    expect(placed.tracks.map((track) => track.type)).toEqual(["video", "video", "audio"]);
  });

  it("特效軌道在最上面時，移到所有軌道上方的影片片段仍放在特效軌道下方", () => {
    const base = timelineOf(["video", [[0, 1], [5, 1]]]);
    const t: Timeline = { ...base, tracks: [{ id: "fx", type: "effect", clips: base.tracks[0].clips.slice(1) }, ...base.tracks] };
    const moved = moveClip(t, clipId(t, 1, 0), { kind: "aboveTop", time: 4 });
    expect(moved.tracks.map((track) => track.type)).toEqual(["effect", "video", "video"]);
    expect(spans(moved, 1)).toEqual([[4, 5]]);
  });
});

describe("移除空的軌道", () => {
  const two = () => timelineOf(["video", [[0, 1]]], ["video", [[0, 2]]]);
  const select = (t: Timeline, trackIndex: number) => selectClip(t, clipId(t, trackIndex));

  it("移動、剪下、刪除後變空的軌道自動移除", () => {
    const t = two();
    expect(layout(moveClip(t, clipId(t, 0), on(t, 1, 5)))).toEqual([["video", [[0, 2], [5, 6]]]]);
    expect(layout(cutSelection(select(t, 0)))).toEqual([["video", [[0, 2]]]]);
    expect(layout(deleteSelection(select(t, 1)))).toEqual([["video", [[0, 1]]]]);
  });

  it("至少保留一條影片軌道，即使它是空的", () => {
    const t = withClips([[3, 1]]);
    expect(layout(cutSelection(select(t, 0)))).toEqual([["video", []]]);
    expect(layout(deleteSelection(select(t, 0)))).toEqual([["video", []]]);
  });

  it("只剩聲音軌道有片段時，仍保留一條空的影片軌道", () => {
    const t = timelineOf(["video", [[0, 1]]], ["audio", [[0, 1]]]);
    expect(layout(deleteSelection(select(t, 0)))).toEqual([["video", []], ["audio", [[0, 1]]]]);
  });
});

describe("吸附規則", () => {
  it("重疊在既有片段的前段時，緊貼在它之前", () => {
    const timeline = withClips([[10, 4], [8, 3]]);
    expect(spans(timeline, 0)).toEqual([[7, 10], [10, 14]]);
  });

  it("重疊在既有片段的後段時，緊貼在它之後", () => {
    const timeline = withClips([[10, 4], [13, 3]]);
    expect(spans(timeline, 0)).toEqual([[10, 14], [14, 17]]);
  });

  it("前面放不下時（會超過時間 0），緊貼在後面", () => {
    const timeline = withClips([[1, 4], [0.5, 3]]);
    expect(spans(timeline, 0)).toEqual([[1, 5], [5, 8]]);
  });

  it("夾在兩個片段中間放不下時，往後找第一個放得下的空白", () => {
    // 片段在 [0,4]、[5,9]、[10,11]、[20,22]；3 秒的片段放在 4.5：
    // 前後的空白都只有 1 秒，[11,20] 是第一個放得下的空白
    const timeline = withClips([[0, 4], [5, 4], [10, 1], [20, 2], [4.5, 3]]);
    expect(spans(timeline, 0)).toEqual([[0, 4], [5, 9], [10, 11], [11, 14], [20, 22]]);
  });

  it("後面都沒有放得下的空白時，放在最後一個片段之後", () => {
    const timeline = withClips([[0, 4], [5, 4], [10, 1], [4.5, 3]]);
    expect(spans(timeline, 0)).toEqual([[0, 4], [5, 9], [10, 11], [11, 14]]);
  });

  it("不會影響其他軌道", () => {
    const t = timelineOf(["video", [[0, 4]]], ["video", [[0, 4]]]);
    const placed = placeClip(t, asset(4), on(t, 1, 3));
    expect(spans(placed, 0)).toEqual([[0, 4]]);
    expect(spans(placed, 1)).toEqual([[0, 4], [4, 8]]);
  });

  it("緊貼在前面時，浮點誤差不會讓起點變成負的", () => {
    // 0.1 + 0.2 比 0.3 多一點點：長度 0.1 + 0.2 的片段放在起點 0.3 的片段之前
    const t = withClips([[0.3, 4], [0.2, 0.1 + 0.2]]);
    expect(t.tracks[0].clips[0].start).toBe(0);
  });

  it("放到負的時間點時，從 0 開始", () => {
    expect(spans(withClips([[-2, 3]]), 0)).toEqual([[0, 3]]);
  });
});

describe("時間軸總長", () => {
  it("沒有片段時是 0", () => {
    expect(timelineDuration(createTimeline())).toBe(0);
  });

  it("是所有軌道中最後一個片段的結尾", () => {
    const timeline = timelineOf(["video", [[4, 2]]], ["video", [[2, 3], [10, 5]]], ["audio", [[0, 3]]]);
    expect(timelineDuration(timeline)).toBe(15);
  });
});

describe("移動片段", () => {
  it("在同一條軌道上往右移，與自己原本的位置重疊也不會吸附", () => {
    const t = withClips([[0, 4]]);
    expect(spans(moveClip(t, clipId(t, 0), on(t, 0, 2)), 0)).toEqual([[2, 6]]);
  });

  it("移到會和其他片段重疊的位置時，套用吸附規則", () => {
    const t = withClips([[0, 2], [10, 4]]);
    expect(spans(moveClip(t, clipId(t, 0), on(t, 0, 13)), 0)).toEqual([[10, 14], [14, 16]]);
  });

  it("可以換到其他軌道，片段的 id 和素材不變", () => {
    const t = timelineOf(["video", [[0, 1]]], ["video", [[0, 3], [8, 1]]]);
    const original = t.tracks[1].clips[0];
    const moved = moveClip(t, original.id, on(t, 0, 5));
    expect(spans(moved, 1)).toEqual([[8, 9]]);
    expect(moved.tracks[0].clips[1]).toEqual({ ...original, start: 5 });
  });

  it("找不到片段或軌道時不改變狀態", () => {
    const t = withClips([[0, 3]]);
    expect(moveClip(t, "nope", on(t, 0, 5))).toBe(t);
    expect(moveClip(t, clipId(t, 0), { kind: "track", trackId: "nope", time: 5 })).toBe(t);
  });
});

describe("空白", () => {
  it("第一個片段之前和兩個片段之間是空白，最後一個片段之後不算", () => {
    const t = withClips([[2, 2], [6, 2], [8, 1]]);
    expect(trackGaps(t.tracks[0])).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 6 },
    ]);
  });

  it("沒有片段的軌道沒有空白", () => {
    expect(trackGaps(createTimeline().tracks[0])).toEqual([]);
  });

  it("刪除第一個片段之前的空白，所有片段往前移動空白的長度", () => {
    const t = withClips([[2, 2], [6, 2]]);
    expect(spans(deleteGap(t, t.tracks[0].id, 0), 0)).toEqual([[0, 2], [4, 6]]);
  });

  it("刪除片段之間的空白，空白之後的片段全部往前移動，之前的不動", () => {
    const t = withClips([[0, 2], [5, 1], [6, 2], [10, 1]]);
    expect(spans(deleteGap(t, t.tracks[0].id, 2), 0)).toEqual([[0, 2], [2, 3], [3, 5], [7, 8]]);
  });

  it("其他軌道不受影響", () => {
    const t = timelineOf(["video", [[3, 2]]], ["video", [[3, 2]]]);
    const after = deleteGap(t, t.tracks[0].id, 0);
    expect(spans(after, 0)).toEqual([[0, 2]]);
    expect(after.tracks[1]).toBe(t.tracks[1]);
  });

  it("指定的位置不是空白時不改變狀態", () => {
    const t = withClips([[2, 2]]);
    expect(deleteGap(t, t.tracks[0].id, 3)).toBe(t);
  });
});

describe("選取", () => {
  it("一開始沒有選取；選取一個片段會取代之前的選取；可以取消選取", () => {
    const t = withClips([[0, 2], [5, 2]]);
    expect(t.selectedClipId).toBeNull();
    const [a, b] = t.tracks[0].clips;
    expect(selectClip(t, a.id).selectedClipId).toBe(a.id);
    expect(selectClip(selectClip(t, a.id), b.id).selectedClipId).toBe(b.id);
    expect(clearSelection(selectClip(t, a.id)).selectedClipId).toBeNull();
  });
});

describe("剪下、複製、貼上", () => {
  /** 第 0 條軌道上有 [0,2]、[3,5]、[8,10]，選取中間那個；第 1 條軌道上有 [30,31] */
  function withSelection(): Timeline {
    const t = timelineOf(["video", [[0, 2], [3, 2], [8, 2]]], ["video", [[30, 1]]]);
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
    const pasted = paste(cut, on(cut, 1, 4));
    expect(spans(pasted, 1)).toEqual([[4, 6], [30, 31]]);
    expect(pasted.clipboard).toBeNull();
    expect(paste(pasted, on(pasted, 1, 20))).toBe(pasted);
  });

  it("複製的片段可以貼上多次，每次都是新的片段", () => {
    const t = withSelection();
    const copied = copySelection(t);
    const once = paste(copied, on(copied, 1, 0));
    const twice = paste(once, on(once, 1, 10));
    expect(spans(twice, 1)).toEqual([[0, 2], [10, 12], [30, 31]]);
    expect(spans(twice, 0)).toEqual(spans(t, 0));
    const ids = twice.tracks.flatMap((tr) => tr.clips.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(twice.tracks[1].clips.every((c) => c.assetId === t.tracks[0].clips[1].assetId)).toBe(true);
  });

  it("貼上的片段會被選取", () => {
    const copied = copySelection(withSelection());
    const pasted = paste(copied, on(copied, 1, 0));
    expect(pasted.selectedClipId).toBe(clipId(pasted, 1));
  });

  it("貼上的位置會重疊時，套用吸附規則", () => {
    const copied = copySelection(withSelection());
    // 2 秒的片段貼在 8.5，和 [8,10] 重疊在後段 → 緊貼在 10 之後
    expect(spans(paste(copied, on(copied, 0, 8.5)), 0)).toEqual([[0, 2], [3, 5], [8, 10], [10, 12]]);
  });

  it("新的剪下或複製會取代剪貼簿的內容", () => {
    const t = timelineOf(["video", [[0, 2], [3, 2], [5, 3]]]);
    const first = t.tracks[0].clips[1];
    const second = t.tracks[0].clips.find((c) => c.duration === 3)!;
    const replaced = copySelection(selectClip(copySelection(selectClip(t, first.id)), second.id));
    expect(replaced.clipboard).toEqual({ clip: second, source: "copy" });
  });

  it("剪貼簿是空的時候，貼上不改變狀態", () => {
    const t = withSelection();
    expect(paste(t, on(t, 1, 0))).toBe(t);
  });

  it("沒有選取片段時，剪下和複製什麼都不做", () => {
    const t = withClips([[0, 2]]);
    expect(cutSelection(t)).toBe(t);
    expect(copySelection(t)).toBe(t);
  });
});

describe("刪除片段", () => {
  const three = () => timelineOf(["video", [[1, 2]]], ["video", [[0, 2], [2, 3], [5, 1]]]);
  const selectMiddle = (t: Timeline) => selectClip(t, t.tracks[1].clips[1].id);

  it("刪除選取的片段，原位置留下空白，其他片段和其他軌道不變", () => {
    const before = selectMiddle(three());
    const after = deleteSelection(before);
    expect(spans(after, 1)).toEqual([[0, 2], [5, 6]]);
    expect(trackGaps(after.tracks[1])).toEqual([{ start: 2, end: 5 }]);
    expect(after.tracks[0]).toEqual(before.tracks[0]);
  });

  it("刪除後沒有選取任何片段", () => {
    expect(deleteSelection(selectMiddle(three())).selectedClipId).toBeNull();
  });

  it("剪貼簿不變，仍可以貼上之前複製的片段", () => {
    const t = three();
    const copied = copySelection(selectClip(t, t.tracks[0].clips[0].id));
    const deleted = deleteSelection(selectMiddle(copied));
    expect(deleted.clipboard).toEqual(copied.clipboard);
    expect(spans(paste(deleted, on(deleted, 0, 7)), 0)).toEqual([[1, 3], [7, 9]]);
  });

  it("沒有選取片段時，狀態不變", () => {
    const t = three();
    expect(deleteSelection(t)).toBe(t);
  });
});

describe("分割片段", () => {
  /** 第 0 條軌道上一個 [10, 16) 的片段，已選取 */
  const selected = () => {
    const t = withClips([[10, 6]]);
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
    const base = timelineOf(["video", [[10, 6], [16, 2]]], ["video", [[11, 3]]]);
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

describe("分離聲音", () => {
  /** 一個從素材第 2 秒開始、放在 [5, 9) 的片段，已選取 */
  const selected = () => {
    const t = withClips([[3, 6]]);
    return splitSelection(selectClip(t, clipId(t, 0)), 5);
  };

  it("在影片軌道下方新增聲音軌道，放入時間相同的音軌片段", () => {
    const t = selected();
    const detached = detachAudio(t, true);
    expect(detached.tracks.map((track) => track.type)).toEqual(["video", "audio"]);
    const { id, ...audio } = detached.tracks[1].clips[0];
    expect(audio).toEqual({ type: "audio", assetId: "a", start: 5, sourceStart: 2, duration: 4 });
    expect(t.tracks[0].clips.map((c) => c.id)).not.toContain(id);
  });

  it("只有原片段標記成聲音已分離", () => {
    const detached = detachAudio(selected(), true);
    expect(detached.tracks[0].clips.map((c) => c.audioDetached ?? false)).toEqual([false, true]);
  });

  it("每次分離都新增一條聲音軌道，在聲音軌道的最上面", () => {
    const first = detachAudio(selected(), true);
    const second = detachAudio(selectClip(first, clipId(first, 0, 0)), true);
    expect(layout(second)).toEqual([
      ["video", [[3, 5], [5, 9]]],
      ["audio", [[3, 5]]],
      ["audio", [[5, 9]]],
    ]);
  });

  it("移動或刪除原片段時，音軌片段不受影響", () => {
    const t = detachAudio(selected(), true);
    const original = clipId(t, 0, 1);
    expect(spans(moveClip(t, original, on(t, 0, 20)), 1)).toEqual([[5, 9]]);
    expect(spans(deleteSelection(selectClip(t, original)), 1)).toEqual([[5, 9]]);
  });

  it("沒有聲音、已分離過的片段，以及音軌片段都不能分離", () => {
    const silent = selected();
    const detached = detachAudio(silent, true);
    const cases: [Timeline, boolean][] = [
      [silent, false],
      [selectClip(detached, clipId(detached, 0, 1)), true],
      [selectClip(detached, clipId(detached, 1)), true],
      [clearSelection(silent), true],
    ];
    for (const [t, hasAudio] of cases) {
      expect(canDetachAudio(t, hasAudio)).toBe(false);
      expect(detachAudio(t, hasAudio)).toBe(t);
    }
    expect(canDetachAudio(silent, true)).toBe(true);
  });

  it("分割、複製、貼上已分離的片段後，得到的片段仍然沒有聲音", () => {
    const base = detachAudio(selected(), true);
    const t = selectClip(base, clipId(base, 0, 1));
    const split = splitSelection(t, 6);
    expect(split.tracks[0].clips.slice(1).map((c) => c.audioDetached)).toEqual([true, true]);
    const pasted = paste(copySelection(t), on(t, 0, 30));
    expect(pasted.tracks[0].clips.at(-1)).toMatchObject({ start: 30, audioDetached: true });
  });
});

describe("音軌片段", () => {
  /** V1 [0,4]、A1 [0,4] 和 [6,8]、A2 [0,1] */
  const mixed = () =>
    timelineOf(["video", [[0, 4]]], ["audio", [[0, 4], [6, 2]]], ["audio", [[0, 1]]]);

  it.each([
    [1, "above", 1],
    [1, "below", 2],
    [2, "below", 3],
  ] as const)("放在第 %i 條軌道的 %s 時，在該位置新增聲音軌道", (index, edge, inserted) => {
    const t = mixed();
    const moved = moveClip(t, clipId(t, 1, 1), on(t, index, 9, edge));
    expect(moved.tracks.map((track) => track.type)).toEqual(["video", "audio", "audio", "audio"]);
    expect(spans(moved, inserted)).toEqual([[9, 11]]);
  });

  it("可以剪下、貼上和分割，聲音軌道變空時自動移除", () => {
    const t = mixed();
    const cut = cutSelection(selectClip(t, clipId(t, 2)));
    expect(layout(cut)).toEqual(layout(t).slice(0, 2));
    const pasted = paste(cut, on(cut, 1, 10));
    expect(spans(pasted, 1)).toEqual([[0, 4], [6, 8], [10, 11]]);
    expect(spans(splitSelection(selectClip(t, clipId(t, 1)), 1), 1)).toEqual([[0, 1], [1, 4], [6, 8]]);
  });

  it.each([undefined, "above", "below"] as const)("類型不符的拖放和貼上不做任何事（%s）", (edge) => {
    const t = mixed();
    expect(moveClip(t, clipId(t, 0), on(t, 1, 9, edge))).toBe(t);
    expect(moveClip(t, clipId(t, 1), on(t, 0, 9, edge))).toBe(t);
    expect(placeClip(t, asset(2), on(t, 1, 9, edge))).toBe(t);
    const copiedVideo = copySelection(selectClip(t, clipId(t, 0)));
    expect(paste(copiedVideo, on(t, 1, 9, edge))).toBe(copiedVideo);
    const copiedAudio = copySelection(selectClip(t, clipId(t, 1)));
    expect(paste(copiedAudio, on(t, 0, 9, edge))).toBe(copiedAudio);
  });

  it("移到所有軌道下方的空白處時，在最下面新增聲音軌道，並放在那個時間點", () => {
    const t = mixed();
    const moved = moveClip(t, clipId(t, 1, 1), { kind: "belowBottom", time: 9 });
    expect(layout(moved)).toEqual([
      ["video", [[0, 4]]],
      ["audio", [[0, 4]]],
      ["audio", [[0, 1]]],
      ["audio", [[9, 11]]],
    ]);
  });

  it("最下面軌道唯一的片段移到空白處時，等於留在同一條軌道", () => {
    const t = mixed();
    const moved = moveClip(t, clipId(t, 2), { kind: "belowBottom", time: 9 });
    expect(moved.tracks.map((track) => track.id)).toEqual(t.tracks.map((track) => track.id));
    expect(spans(moved, 2)).toEqual([[9, 10]]);
  });

  it("剪下唯一的音軌片段後，可以貼回空白處", () => {
    const t = timelineOf(["video", [[0, 4]]], ["audio", [[0, 4]]]);
    const cut = cutSelection(selectClip(t, clipId(t, 1)));
    expect(cut.tracks).toHaveLength(1);
    const pasted = paste(cut, { kind: "belowBottom", time: 2 });
    expect(layout(pasted)).toEqual([["video", [[0, 4]]], ["audio", [[2, 6]]]]);
  });

  it("影片素材和片段放到或貼到空白處時，不做任何事", () => {
    const t = mixed();
    const blank: Target = { kind: "belowBottom", time: 9 };
    expect(placeClip(t, asset(2), blank)).toBe(t);
    expect(moveClip(t, clipId(t, 0), blank)).toBe(t);
    const copied = copySelection(selectClip(t, clipId(t, 0)));
    expect(paste(copied, blank)).toBe(copied);
  });

  it("移到所有軌道的上方時不做任何事", () => {
    const t = mixed();
    expect(moveClip(t, clipId(t, 1), { kind: "aboveTop", time: 0 })).toBe(t);
  });
});
