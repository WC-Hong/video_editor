import { useCallback, useEffect, useRef, useState } from "react";
import { filesExist } from "../files";
import { addRecentLut, parseLutList, removeLuts, serializeLutList } from "./lutList";

const STORAGE_KEY = "recent-luts";

async function findMissing(paths: string[]): Promise<string[]> {
  const exists = await filesExist(paths);
  return paths.filter((_, i) => !exists[i]);
}

/** 最近用過的 LUT，存在本機。每次改變時就儲存，不等到關閉程式。 */
export function useLutList() {
  const [list, setList] = useState<string[]>(() => parseLutList(localStorage.getItem(STORAGE_KEY)));
  /** 使用途中不見的檔案，留在清單裡但不能選 */
  const [missing, setMissing] = useState<string[]>([]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, serializeLutList(list));
  }, [list]);

  // 啟動時移除找不到的檔案，只檢查一次
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    findMissing(list).then(
      (gone) => gone.length > 0 && setList((list) => removeLuts(list, gone)),
      (e) => console.error("檢查 LUT 失敗", e),
    );
  }, [list]);

  const use = useCallback((path: string) => setList((list) => addRecentLut(list, path)), []);
  /** 重新檢查這些檔案還在不在 */
  const refresh = useCallback(async (paths: string[]) => setMissing(await findMissing(paths)), []);
  return { list, missing, use, refresh };
}
