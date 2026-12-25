import { describe, expect, it } from "vitest";
import { clampEditorHeight, clampLibraryWidth } from "./panelSizes";

describe("素材庫寬度", () => {
  it("拖到比一欄素材卡片還窄時，停在一欄的寬度", () => {
    expect(clampLibraryWidth(50, 1600)).toBe(192);
  });

  it("拖到超過視窗寬度一半時，停在一半", () => {
    expect(clampLibraryWidth(1200, 1600)).toBe(800);
  });

  it("在範圍內時照拖動的寬度", () => {
    expect(clampLibraryWidth(400, 1600)).toBe(400);
  });
});

describe("編輯區高度", () => {
  it("拖到比時間尺加一條軌道還矮時，停在剛好放得下的高度", () => {
    expect(clampEditorHeight(10, 900)).toBe(92);
  });

  it("拖到超過視窗高度 70% 時，停在 70%", () => {
    expect(clampEditorHeight(800, 900)).toBe(630);
  });

  it("在範圍內時照拖動的高度", () => {
    expect(clampEditorHeight(300, 900)).toBe(300);
  });
});
