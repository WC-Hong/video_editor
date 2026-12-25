import { describe, expect, it } from "vitest";
import { Timeline, createTimeline, placeClip, timelineDuration } from "./timeline";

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
