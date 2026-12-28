import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Timeline, adjustColor } from "../editor/timeline";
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
  /** 套用到片段；null 是解除片段的 LUT */
  apply: (clipId: string, lut: Lut | null) => void;
  /** 讓使用者選一個檔案，加進清單，還不會套用。取消或檔案不能用時是 null */
  browse: () => Promise<Lut | null>;
}

/** 選擇和套用片段的 LUT。使用之前先檢查檔案，不能用時顯示訊息，片段維持原本的設定。 */
export function useLut({ onEdit, onError }: Options): LutActions {
  const { list, missing, use, refresh } = useLutList();

  /** 檢查檔案並移到清單最前面，回傳實際的位置；不能用時顯示訊息，回傳 null */
  const check = useCallback(
    async (lut: Lut): Promise<Lut | null> => {
      const { path, status } = await locate(lut);
      if (status !== "ok") {
        onError(`${status === "missing" ? "找不到" : "無法讀取"} LUT：${fileName(path)}`);
        return null;
      }
      use(path);
      return { path };
    },
    [onError, use],
  );

  const apply = useCallback(
    async (clipId: string, selected: Lut | null) => {
      const lut = selected && (await check(selected));
      if (lut) onEdit((t) => adjustColor(t, clipId, { lut, lutEnabled: true }));
      else if (!selected) onEdit((t) => adjustColor(t, clipId, NO_LUT));
    },
    [check, onEdit],
  );

  const browse = useCallback(async () => {
    const path = await open({ multiple: false, directory: false, filters: [{ name: "LUT", extensions: ["cube"] }] });
    return path === null ? null : check({ path });
  }, [check]);

  return { recent: list, missing, checkMissing: refresh, apply, browse };
}
