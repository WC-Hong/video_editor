import { invoke } from "@tauri-apps/api/core";

/** 每個檔案存不存在 */
export function filesExist(paths: string[]): Promise<boolean[]> {
  return invoke<boolean[]>("files_exist", { paths });
}
