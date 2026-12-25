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
