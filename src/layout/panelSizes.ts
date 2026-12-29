/** 素材庫左邊子群組 tab 的寬度，要和 App.css 的 .library-tabs 一致。 */
const LIBRARY_TABS_WIDTH = 72;
/** 一張素材卡片的寬度，素材庫扣掉 tab 後至少要放得下一欄。 */
const ASSET_CARD_WIDTH = 160;
const LIBRARY_PADDING = 16;
const LIBRARY_MIN_WIDTH = LIBRARY_TABS_WIDTH + ASSET_CARD_WIDTH + LIBRARY_PADDING * 2;
const LIBRARY_MAX_RATIO = 0.5;

/** 編輯工具列的高度，要和 App.css 的 .edit-toolbar 一致 */
const TOOLBAR_HEIGHT = 40;
const TIMESCALE_HEIGHT = 28;
const TRACK_HEIGHT = 64;
const EDITOR_MIN_HEIGHT = TOOLBAR_HEIGHT + TIMESCALE_HEIGHT + TRACK_HEIGHT;
const EDITOR_MAX_RATIO = 0.7;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 素材庫寬度：最少放得下 tab 和一欄素材卡片，最多佔視窗寬度的 50%。 */
export function clampLibraryWidth(requested: number, windowWidth: number): number {
  return clamp(requested, LIBRARY_MIN_WIDTH, windowWidth * LIBRARY_MAX_RATIO);
}

/** 編輯區高度：最少放得下編輯工具列、時間尺和一條軌道，最多佔視窗高度的 70%。 */
export function clampEditorHeight(requested: number, windowHeight: number): number {
  return clamp(requested, EDITOR_MIN_HEIGHT, windowHeight * EDITOR_MAX_RATIO);
}

/** 使用者拖出來的面板大小（像素），顯示時才限制在視窗允許的範圍內。 */
export interface PanelSizes {
  libraryWidth: number;
  editorHeight: number;
}

/** 編輯區預設剛好顯示 2 條影片軌道，再多留一點 */
const DEFAULT_PANEL_SIZES: PanelSizes = {
  libraryWidth: 480,
  editorHeight: TOOLBAR_HEIGHT + TIMESCALE_HEIGHT + TRACK_HEIGHT * 2 + 25,
};

export function serializePanelSizes(sizes: PanelSizes): string {
  return JSON.stringify(sizes);
}

/** 還原記錄的大小；沒有紀錄或內容無效時使用預設值。 */
export function parsePanelSizes(saved: string | null): PanelSizes {
  const valid = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  try {
    const { libraryWidth, editorHeight } = JSON.parse(saved ?? "") as Partial<PanelSizes>;
    if (valid(libraryWidth) && valid(editorHeight)) return { libraryWidth, editorHeight };
  } catch {
    // 不是 JSON，當作沒有紀錄
  }
  return DEFAULT_PANEL_SIZES;
}
