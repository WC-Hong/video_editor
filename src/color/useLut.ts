import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Clip, Timeline, adjustColor } from "../editor/timeline";
import { fileName } from "../library/asset";

/** 和 Rust 的 LutStatus 一致 */
type LutStatus = "ok" | "missing" | "unreadable";

interface Options {
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  onError: (message: string) => void;
}

/** 選擇和開關片段的 LUT。套用之前先檢查檔案，不能用時顯示訊息，片段維持原本的設定。 */
export function useLut({ onEdit, onError }: Options) {
  const apply = useCallback(
    async (clipId: string, path: string) => {
      const status = await invoke<LutStatus>("check_lut", { path });
      if (status === "missing") {
        onError(`找不到 LUT：${fileName(path)}`);
      } else if (status === "unreadable") {
        onError(`無法讀取 LUT：${fileName(path)}`);
      } else {
        onEdit((t) => adjustColor(t, clipId, { lut: { path }, lutEnabled: true }));
      }
    },
    [onEdit, onError],
  );

  const browse = useCallback(
    async (clipId: string) => {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "LUT", extensions: ["cube"] }] });
      if (path !== null) await apply(clipId, path);
    },
    [apply],
  );

  const setEnabled = useCallback(
    async (clip: Clip, enabled: boolean) => {
      if (!enabled) onEdit((t) => adjustColor(t, clip.id, { lutEnabled: false }));
      else if (clip.color?.lut) await apply(clip.id, clip.color.lut.path);
    },
    [apply, onEdit],
  );

  return { browse, setEnabled };
}
