import { describe, expect, it } from "vitest";
import { addAssets } from "../library/asset";
import { edit, startHistory, undo } from "../editor/history";
import { ColorAdjustment, NO_COLOR } from "../color/color";
import {
  adjustColor,
  createTimeline,
  deleteSelection,
  detachAudio,
  openTimeline,
  placeClip,
  selectClip,
} from "../editor/timeline";
import {
  ProjectFile,
  SavedAsset,
  SavedLut,

  locateLuts,
  lutsOf,
  mapLuts,
  parseProject,
  projectName,
  sameContent,
  serializeProject,
} from "./projectFile";

const asset = (id: string): SavedAsset => ({
  id,
  type: "video",
  path: `D:\\影片\\${id}.mp4`,
  relativePath: `..\\影片\\${id}.mp4`,
  duration: 60,
  width: 1920,
  height: 1080,
  hasAudio: true,
});

const LUT = { path: "D:\\LUT\\a.cube", relativePath: "..\\LUT\\a.cube" };
const COLOR = {
  lut: LUT,
  lutEnabled: true,
  lutStrength: 80,
  temperature: -50,
  tint: 50,
  saturation: 1,
  exposure: -2,
  contrast: 3,
};

/** 兩個素材；一個已分離聲音、有色彩調整的片段和它的音軌片段 */
function project(): ProjectFile {
  const empty = createTimeline();
  const placed = placeClip(empty, asset("asset-1"), { kind: "track", trackId: empty.tracks[0].id, time: 3.25 });
  const clipId = placed.tracks[0].clips[0].id;
  const { tracks } = adjustColor(detachAudio(selectClip(placed, clipId), true), clipId, { ...COLOR, lut: null });
  tracks[0].clips[0].color!.lut = LUT;
  return {
    exportDirectory: "D:\\輸出",
    assets: [asset("asset-1"), { ...asset("asset-2"), relativePath: null, hasAudio: false }],
    tracks: tracks as ProjectFile["tracks"],
  };
}

/** 第一個片段有全部的外觀設定和倒放，第二個是定鏡 */
function decorated(): ProjectFile {
  const { tracks, ...rest } = project();
  const [clip] = tracks[0].clips;
  const short = { ...clip, sourceStart: 5, duration: 5 };
  const clips = [
    {
      ...short,
      transform: { x: -12.5, y: 300, scale: 0.05, mirrorX: true, mirrorY: false, rotation: 270 as const },
      crop: { x: 0.1, y: 0, width: 0.9, height: 0.25 },
      mask: { shape: "heart" as const, x: -3, y: 4, rotation: 359, width: 300, height: 300, feather: 100, roundness: 7 },
      reversed: true,
      reversedRange: { start: 4, end: 10 },
    },
    { ...short, id: "clip-99", start: short.start + 5, freeze: 7.5 },
  ];
  return { ...rest, tracks: [{ ...tracks[0], clips }, tracks[1]] };
}

/** 改掉存好的 JSON 裡的一部分 */
function tampered(change: (json: any) => void): string {
  const json = JSON.parse(serializeProject(project()));
  change(json);
  return JSON.stringify(json);
}

describe("專案檔", () => {
  it("存檔後再讀取，素材、軌道、片段、聲音已分離的標記、色彩調整和匯出目錄都相同", () => {
    expect(parseProject(serializeProject(project()))).toEqual(project());
  });

  it("空的新專案也能存檔後再讀取", () => {
    const empty: ProjectFile = { exportDirectory: null, assets: [], tracks: mapLuts(createTimeline().tracks, () => NO_COLOR) };
    expect(parseProject(serializeProject(empty))).toEqual(empty);
  });

  it("寫出規定的格式", () => {
    const json = JSON.parse(serializeProject(project()));
    expect(json).toMatchObject({ format: "video_editor-project", version: 3, exportDirectory: "D:\\輸出" });
    expect(json.assets[0]).toEqual(asset("asset-1"));
    expect(json.tracks.map((t: any) => t.type)).toEqual(["video", "audio"]);
    expect(json.tracks[0].clips[0]).toMatchObject({ type: "video", assetId: "asset-1", audioDetached: true });
    expect(json.tracks[1].clips[0]).not.toHaveProperty("audioDetached");
    expect(json.tracks[0].clips[0].color).toEqual(COLOR);
    expect(json.tracks[1].clips[0]).not.toHaveProperty("color");
  });

  it.each<[string, string]>([
    ["空的檔案", ""],
    ["不是 JSON", "不是 JSON"],
    ["不是物件", "null"],
    ["其他格式", tampered((p) => (p.format = "other"))],
    ["沒有版本", tampered((p) => delete p.version)],
    ["沒有素材", tampered((p) => delete p.assets)],
    ["沒有軌道", tampered((p) => (p.tracks = []))],
    ["匯出目錄不是文字", tampered((p) => (p.exportDirectory = 3))],
    ["素材沒有路徑", tampered((p) => delete p.assets[0].path)],
    ["素材長度無效", tampered((p) => (p.assets[0].duration = 0))],
    ["素材 id 重複", tampered((p) => (p.assets[1].id = "asset-1"))],
    ["片段的素材不存在", tampered((p) => (p.tracks[0].clips[0].assetId = "nope"))],
    ["片段的起點是負的", tampered((p) => (p.tracks[0].clips[0].start = -1))],
    ["片段的長度不是數字", tampered((p) => (p.tracks[0].clips[0].duration = "5"))],
    ["片段 id 重複", tampered((p) => (p.tracks[1].clips[0].id = p.tracks[0].clips[0].id))],
    ["片段的種類和軌道不符", tampered((p) => (p.tracks[0].clips[0].type = "audio"))],
    ["片段重疊", tampered((p) => p.tracks[0].clips.push({ ...p.tracks[0].clips[0], id: "clip-9", start: 4 }))],
    ["聲音軌道在影片軌道上方", tampered((p) => p.tracks.reverse())],
    ["色彩調整超出範圍", tampered((p) => (p.tracks[0].clips[0].color.tint = 50.5))],
    ["色彩調整低於範圍", tampered((p) => (p.tracks[0].clips[0].color.exposure = -51))],
    ["色彩調整不是數字", tampered((p) => (p.tracks[0].clips[0].color.contrast = "3"))],
    ["色彩調整少了一項", tampered((p) => delete p.tracks[0].clips[0].color.saturation)],
    ["色彩調整不是物件", tampered((p) => (p.tracks[0].clips[0].color = null))],
    ["LUT 沒有路徑", tampered((p) => delete p.tracks[0].clips[0].color.lut.path)],
    ["LUT 不是物件", tampered((p) => (p.tracks[0].clips[0].color.lut = "a.cube"))],
    ["LUT 的強度超出範圍", tampered((p) => (p.tracks[0].clips[0].color.lutStrength = 101))],
    ["LUT 的「套用」不是布林值", tampered((p) => (p.tracks[0].clips[0].color.lutEnabled = 1))],
    ["沒有 LUT 卻打開「套用」", tampered((p) => (p.tracks[0].clips[0].color.lut = null))],
    ["音軌片段有色彩調整", tampered((p) => (p.tracks[1].clips[0].color = COLOR))],
    ["不認得的軌道種類", tampered((p) => (p.tracks[0].type = "other"))],
  ])("拒絕損壞的內容：%s", (_name, text) => {
    expect(() => parseProject(text)).toThrow("檔案已損壞，或不是專案檔");
  });

  it("片段的起點因為浮點誤差比 0 小一點點時，當成 0", () => {
    const text = tampered((p) => (p.tracks[0].clips[0].start = -4.4e-16));
    expect(parseProject(text).tracks[0].clips[0].start).toBe(0);
  });

  it("拒絕版本太新的檔案，即使其他內容看不懂", () => {
    const text = JSON.stringify({ format: "video_editor-project", version: 4, tracks: "新的格式" });
    expect(() => parseProject(text)).toThrow("這個專案是用較新版本的程式儲存的");
  });

  it("還沒選過 LUT 時是 null，LUT 在不同磁碟時沒有相對位置", () => {
    const none = tampered((p) => Object.assign(p.tracks[0].clips[0].color, { lut: null, lutEnabled: false }));
    expect(parseProject(none).tracks[0].clips[0].color).toEqual({ ...COLOR, lut: null, lutEnabled: false });
    const far = tampered((p) => (p.tracks[0].clips[0].color.lut.relativePath = null));
    expect(parseProject(far).tracks[0].clips[0].color?.lut).toEqual({ ...LUT, relativePath: null });
  });

  it("位置、裁切、遮罩、倒放和定鏡存檔後再讀取，內容不變", () => {
    const saved = decorated();
    expect(parseProject(serializeProject(saved))).toEqual(saved);
  });

  it("可以開啟版本 2 的專案，儲存時寫成版本 3", () => {
    const old = parseProject(tampered((p) => (p.version = 2)));
    expect(old).toEqual(project());
    expect(JSON.parse(serializeProject(old)).version).toBe(3);
  });

  it.each<[string, (clips: any[]) => void]>([
    ["縮放倍率太小", ([c]) => (c.transform.scale = 0.01)],
    ["不支援的旋轉角度", ([c]) => (c.transform.rotation = 45)],
    ["位置不是數字", ([c]) => (c.transform.x = null)],
    ["裁切超出素材", ([c]) => (c.crop.width = 0.95)],
    ["裁切後沒有畫面", ([c]) => (c.crop.height = 0)],
    ["不認識的遮罩形狀", ([c]) => (c.mask.shape = "cloud")],
    ["愛心的長寬不同", ([c]) => (c.mask.width = 301)],
    ["邊緣模糊超出範圍", ([c]) => (c.mask.feather = 101)],
    ["遮罩的旋轉超出範圍", ([c]) => (c.mask.rotation = 360)],
    ["倒放沒有範圍", ([c]) => delete c.reversedRange],
    ["倒放的範圍不包含片段", ([c]) => (c.reversedRange.end = 9)],
    ["沒有倒放卻有範圍", ([c]) => delete c.reversed],
    ["定鏡的時間是負的", ([, c]) => (c.freeze = -1)],
    ["定鏡又倒放", ([, c]) => Object.assign(c, { reversed: true, reversedRange: { start: 0, end: 60 } })],
  ])("拒絕無效的數值：%s", (_name, change) => {
    const json = JSON.parse(serializeProject(decorated()));
    change(json.tracks[0].clips);
    expect(() => parseProject(JSON.stringify(json))).toThrow("檔案已損壞，或不是專案檔");
  });

  it("音軌片段只能有倒放", () => {
    const audio = (change: object) => tampered((p) => Object.assign(p.tracks[1].clips[0], change));
    expect(parseProject(audio({ reversed: true })).tracks[1].clips[0].reversed).toBe(true);
    const { transform, mask } = decorated().tracks[0].clips[0];
    for (const change of [{ transform }, { mask }, { freeze: 1 }, { reversedRange: { start: 0, end: 60 } }]) {
      expect(() => parseProject(audio(change))).toThrow();
    }
  });

  it("不支援版本 1 的檔案", () => {
    expect(() => parseProject(tampered((p) => (p.version = 1)))).toThrow("這個專案是用舊版本的程式儲存的");
  });
});

/** 所有的 LUT 都找到時，開啟的軌道 */
const located = ({ tracks }: ProjectFile) =>
  locateLuts(tracks, lutsOf(tracks).map((lut) => ({ found: lut.path, relativeTarget: null }))).tracks;

describe("開啟專案時的 LUT", () => {
  /** 三個片段依序使用這些 LUT，都打開「套用」 */
  const tracksWith = (luts: SavedLut[]): ProjectFile["tracks"] => {
    const [video] = project().tracks;
    const clips = luts.map((lut, i) => ({
      ...video.clips[0],
      id: `clip-${i}`,
      start: i * 100,
      color: { ...COLOR, lut },
    }));
    return [{ ...video, clips }];
  };
  const a: SavedLut = { path: "D:\\LUT\\a.cube", relativePath: "LUT\\a.cube" };
  const b: SavedLut = { path: "D:\\LUT\\b.cube", relativePath: null };

  it("找到時使用找到的位置，其他設定不變", () => {
    const { tracks, missing } = locateLuts(tracksWith([a]), [
      { found: "E:\\LUT\\a.cube", relativeTarget: "E:\\LUT\\a.cube" },
    ]);
    expect(tracks[0].clips[0].color).toEqual({ ...COLOR, lut: { path: "E:\\LUT\\a.cube" } });
    expect(missing).toEqual([]);
  });

  it("找不到時關閉「套用」，保留位置和強度；同一個 LUT 只列一次", () => {
    const gone = { found: null, relativeTarget: "E:\\LUT\\a.cube" };
    const { tracks, missing } = locateLuts(tracksWith([a, b, { ...a, path: "d:\\lut\\A.cube" }]), [
      gone,
      { found: null, relativeTarget: null },
      gone,
    ]);
    expect(missing).toEqual(["a.cube", "b.cube"]);
    expect(tracks[0].clips[0].color).toEqual({
      ...COLOR,
      lut: { path: a.path, missing: { relativeTarget: "E:\\LUT\\a.cube" } },
      lutEnabled: false,
    });
  });

  it("沒有使用 LUT 的片段不變", () => {
    const { tracks } = project();
    delete tracks[0].clips[0].color;
    expect(locateLuts(tracks, [])).toEqual({ tracks, missing: [] });
  });
});

describe("開啟專案後的 id", () => {
  it("新產生的軌道和片段 id 不和檔案裡的重複", () => {
    const tracks = located(project());
    const opened = openTimeline(tracks);
    expect(opened).toMatchObject({ tracks, selectedClipId: null, clipboard: null });
    const placed = placeClip(opened, asset("asset-1"), { kind: "aboveTop", time: 0 });
    const ids = placed.tracks.flatMap((t) => [t.id, ...t.clips.map((c) => c.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("新匯入的素材 id 不和檔案裡的重複", () => {
    const loaded = { ...asset("x"), name: "x.mp4", thumbnail: "" };
    const opened = [{ ...loaded, id: "asset-7" }, { ...loaded, id: "asset-2" }];
    expect(addAssets(opened, [loaded, loaded]).map((a) => a.id)).toEqual(["asset-7", "asset-2", "asset-8", "asset-9"]);
  });
});

describe("專案名稱", () => {
  it("是檔名去掉副檔名，還沒儲存過時是 New Project", () => {
    expect(projectName(null)).toBe("New Project");
    expect(projectName("D:\\專案\\我的 影片.v2.vjson")).toBe("我的 影片.v2");
    expect(projectName("D:\\專案\\A.VJSON")).toBe("A");
  });
});

describe("未儲存的修改", () => {
  const saved = project();

  it("素材、軌道、片段或匯出目錄不同時，算有修改", () => {
    const [video, audio] = saved.tracks;
    const moved = { ...video, clips: video.clips.map((c) => ({ ...c, start: c.start + 1 })) };
    expect(sameContent(saved, { ...saved, assets: saved.assets.slice(1) })).toBe(false);
    expect(sameContent(saved, { ...saved, tracks: [video] })).toBe(false);
    expect(sameContent(saved, { ...saved, tracks: [moved, audio] })).toBe(false);
    expect(sameContent(saved, { ...saved, exportDirectory: "D:\\別處" })).toBe(false);
  });

  it("存檔後再讀取的內容，不算有修改", () => {
    expect(sameContent(saved, parseProject(serializeProject(saved)))).toBe(true);
  });

  it.each<[string, Partial<ColorAdjustment>]>([
    ["色調", { tint: 0 }],
    ["LUT", { lut: { path: "D:\\b.cube" } }],
    ["「套用」", { lutEnabled: false }],
    ["強度", { lutStrength: 5 }],
  ])("色彩調整改變時算有修改，復原後不算：%s", (_name, changes) => {
    const clipId = saved.tracks[0].clips[0].id;
    const changed = edit(startHistory(openTimeline(located(saved))), (t) => adjustColor(t, clipId, changes));
    expect(sameContent(saved, { ...saved, tracks: changed.timeline.tracks })).toBe(false);
    expect(sameContent(saved, { ...saved, tracks: undo(changed).timeline.tracks })).toBe(true);
  });

  it.each<[string, object]>([
    ["位置", { transform: { x: 1, y: 300, scale: 0.05, mirrorX: true, mirrorY: false, rotation: 270 } }],
    ["裁切", { crop: undefined }],
    ["遮罩", { mask: undefined }],
    ["倒放", { reversed: undefined, reversedRange: undefined }],
    ["定鏡", { freeze: 1 }],
  ])("片段的外觀改變時算有修改：%s", (_name, change) => {
    const before = decorated();
    const [video, audio] = before.tracks;
    const changed = { ...before, tracks: [{ ...video, clips: [{ ...video.clips[0], ...change }, video.clips[1]] }, audio] };
    expect(sameContent(before, decorated())).toBe(true);
    expect(sameContent(before, changed)).toBe(false);
  });

  it("縮圖和名稱不算，選取也不算", () => {
    const assets = saved.assets.map((a) => ({ ...a, thumbnail: "新的縮圖", name: "a.mp4" }));
    const { tracks } = selectClip(openTimeline(located(saved)), saved.tracks[0].clips[0].id);
    expect(sameContent(saved, { ...saved, assets, tracks })).toBe(true);
  });

  it("復原到上次儲存的狀態時，不算有修改", () => {
    const opened = startHistory(selectClip(openTimeline(located(saved)), saved.tracks[0].clips[0].id));
    const deleted = edit(opened, deleteSelection);
    expect(sameContent(saved, { ...saved, tracks: deleted.timeline.tracks })).toBe(false);
    expect(sameContent(saved, { ...saved, tracks: undo(deleted).timeline.tracks })).toBe(true);
  });
});
