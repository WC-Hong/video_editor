import { describe, expect, it } from "vitest";
import { addAssets } from "../library/asset";
import { edit, startHistory, undo } from "../editor/history";
import { NO_COLOR } from "../color/color";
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
  directoryOf,
  exportPath,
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

const COLOR = {
  ...NO_COLOR, temperature: -50, tint: 50, saturation: 1, exposure: -2, contrast: 3 };

/** 兩個素材；一個已分離聲音、有色彩調整的片段和它的音軌片段 */
function project(): ProjectFile {
  const empty = createTimeline();
  const placed = placeClip(empty, asset("asset-1"), { kind: "track", trackId: empty.tracks[0].id, time: 3.25 });
  const clipId = placed.tracks[0].clips[0].id;
  const { tracks } = adjustColor(detachAudio(selectClip(placed, clipId), true), clipId, COLOR);
  return {
    exportDirectory: "D:\\輸出",
    assets: [asset("asset-1"), { ...asset("asset-2"), relativePath: null, hasAudio: false }],
    tracks,
  };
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
    const empty: ProjectFile = { exportDirectory: null, assets: [], tracks: createTimeline().tracks };
    expect(parseProject(serializeProject(empty))).toEqual(empty);
  });

  it("寫出規定的格式", () => {
    const json = JSON.parse(serializeProject(project()));
    expect(json).toMatchObject({ format: "video_editor-project", version: 2, exportDirectory: "D:\\輸出" });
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
    const text = JSON.stringify({ format: "video_editor-project", version: 3, tracks: "新的格式" });
    expect(() => parseProject(text)).toThrow("這個專案是用較新版本的程式儲存的");
  });

  it("不支援版本 1 的檔案", () => {
    expect(() => parseProject(tampered((p) => (p.version = 1)))).toThrow("這個專案是用舊版本的程式儲存的");
  });
});

describe("開啟專案後的 id", () => {
  it("新產生的軌道和片段 id 不和檔案裡的重複", () => {
    const { tracks } = project();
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

  it("色彩調整改變時算有修改，復原後不算", () => {
    const clipId = saved.tracks[0].clips[0].id;
    const changed = edit(startHistory(openTimeline(saved.tracks)), (t) => adjustColor(t, clipId, { tint: 0 }));
    expect(sameContent(saved, { ...saved, tracks: changed.timeline.tracks })).toBe(false);
    expect(sameContent(saved, { ...saved, tracks: undo(changed).timeline.tracks })).toBe(true);
  });

  it("縮圖和名稱不算，選取也不算", () => {
    const assets = saved.assets.map((a) => ({ ...a, thumbnail: "新的縮圖", name: "a.mp4" }));
    const { tracks } = selectClip(openTimeline(saved.tracks), saved.tracks[0].clips[0].id);
    expect(sameContent(saved, { ...saved, assets, tracks })).toBe(true);
  });

  it("復原到上次儲存的狀態時，不算有修改", () => {
    const opened = startHistory(selectClip(openTimeline(saved.tracks), saved.tracks[0].clips[0].id));
    const deleted = edit(opened, deleteSelection);
    expect(sameContent(saved, { ...saved, tracks: deleted.timeline.tracks })).toBe(false);
    expect(sameContent(saved, { ...saved, tracks: undo(deleted).timeline.tracks })).toBe(true);
  });
});

describe("匯出位置", () => {
  it("記錄的目錄是選好的檔案所在的資料夾", () => {
    expect(directoryOf("D:\\輸出\\a.mp4")).toBe("D:\\輸出");
    expect(directoryOf("D:\\a.mp4")).toBe("D:\\");
  });

  it("預設是上次的匯出目錄，檔名是專案名稱", () => {
    expect(exportPath("D:\\輸出", "我的專案")).toBe("D:\\輸出\\我的專案.mp4");
    expect(exportPath("D:\\", "我的專案")).toBe("D:\\我的專案.mp4");
    expect(exportPath(null, "New Project")).toBe("New Project.mp4");
  });
});
