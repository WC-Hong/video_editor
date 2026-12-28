import { describe, expect, it } from "vitest";
import { clampEditorHeight, clampLibraryWidth, parsePanelSizes, serializePanelSizes } from "./panelSizes";

describe("素材庫寬度", () => {
  it("拖到最窄時，扣掉 72px 的 tab 後仍放得下一欄素材（192px）", () => {
    expect(clampLibraryWidth(50, 1600)).toBe(264);
  });

  it("拖到超過視窗寬度一半時，停在一半", () => {
    expect(clampLibraryWidth(1200, 1600)).toBe(800);
  });

  it("在範圍內時照拖動的寬度", () => {
    expect(clampLibraryWidth(400, 1600)).toBe(400);
  });
});

describe("編輯區高度", () => {
  it("拖到比編輯工具列、時間尺加一條軌道還矮時，停在剛好放得下的高度", () => {
    expect(clampEditorHeight(10, 900)).toBe(132);
  });

  it("拖到超過視窗高度 70% 時，停在 70%", () => {
    expect(clampEditorHeight(800, 900)).toBe(630);
  });

  it("在範圍內時照拖動的高度", () => {
    expect(clampEditorHeight(300, 900)).toBe(300);
  });
});

describe("記住面板大小", () => {
  const DEFAULTS = { libraryWidth: 480, editorHeight: 221 };

  it("沒有紀錄時使用預設值：編輯區剛好顯示 2 條影片軌道再多 25px", () => {
    expect(parsePanelSizes(null)).toEqual(DEFAULTS);
  });

  it("還原成使用者拖出來的大小", () => {
    const sizes = { libraryWidth: 612, editorHeight: 333.5 };
    expect(parsePanelSizes(serializePanelSizes(sizes))).toEqual(sizes);
  });

  it.each([
    "",
    "不是 JSON",
    "null",
    "300",
    "{}",
    '{"libraryWidth":500}',
    '{"libraryWidth":"500","editorHeight":300}',
    '{"libraryWidth":500,"editorHeight":null}',
    '{"libraryWidth":-1,"editorHeight":300}',
    '{"libraryWidth":500,"editorHeight":1e999}',
  ])("紀錄無效（%s）時使用預設值", (saved) => {
    expect(parsePanelSizes(saved)).toEqual(DEFAULTS);
  });
});
