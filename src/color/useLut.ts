import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Clip, Timeline, adjustColor } from "../editor/timeline";
import { fileName } from "../library/asset";
import { Lut, NO_LUT } from "./color";
import { useLutList } from "./useLutList";

/** 和 Rust 的 LutStatus 一致 */
type LutStatus = "ok" | "missing" | "unreadable";

interface Options {
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  onError: (message: string) => void;
}

/** 開啟專案時遺失的 LUT，檔案可能放回相對位置或原本的位置，順序和開啟專案時相同。 */
async function locate(lut: Lut): Promise<{ path: string; status: LutStatus }> {
  const target = lut.missing?.relativeTarget;
  for (const path of target ? [target, lut.path] : [lut.path]) {
    const status = await invoke<LutStatus>("check_lut", { path });
    if (status !== "missing") return { path, status };
  }
  return { path: lut.path, status: "missing" };
}

export interface LutActions {
  /** 最近用過的 LUT，最近的在最前面 */
  recent: string[];
  /** 最近一次檢查時不見的檔案 */
  missing: string[];
  checkMissing: (paths: string[]) => void;
  /** 套用到片段，並打開「套用」 */
  apply: (clipId: string, lut: Lut) => void;
  /** 解除片段的 LUT */
  remove: (clipId: string) => void;
  browse: (clipId: string) => void;
  setEnabled: (clip: Clip, enabled: boolean) => void;
}

/** 選擇和開關片段的 LUT。套用之前先檢查檔案，不能用時顯示訊息，片段維持原本的設定。 */
export function useLut({ onEdit, onError }: Options): LutActions {
  const { list, missing, use, refresh } = useLutList();

  const apply = useCallback(
    async (clipId: string, lut: Lut) => {
      const { path, status } = await locate(lut);
      if (status === "missing") {
        onError(`找不到 LUT：${fileName(path)}`);
      } else if (status === "unreadable") {
        onError(`無法讀取 LUT：${fileName(path)}`);
      } else {
        use(path);
        onEdit((t) => adjustColor(t, clipId, { lut: { path }, lutEnabled: true }));
      }
    },
    [onEdit, onError, use],
  );

  const remove = useCallback((clipId: string) => onEdit((t) => adjustColor(t, clipId, NO_LUT)), [onEdit]);

  const browse = useCallback(
    async (clipId: string) => {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "LUT", extensions: ["cube"] }] });
      if (path !== null) await apply(clipId, { path });
    },
    [apply],
  );

  const setEnabled = useCallback(
    async (clip: Clip, enabled: boolean) => {
      const lut = clip.color?.lut;
      if (!enabled) onEdit((t) => adjustColor(t, clip.id, { lutEnabled: false }));
      else if (lut) await apply(clip.id, lut);
    },
    [apply, onEdit],
  );

  return { recent: list, missing, checkMissing: refresh, apply, remove, browse, setEnabled };
}
