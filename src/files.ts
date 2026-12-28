import { invoke } from "@tauri-apps/api/core";

/** 這些檔案裡，現在找不到的 */
export async function findMissing(paths: string[]): Promise<string[]> {
  const exists = await filesExist(paths);
  return paths.filter((_, i) => !exists[i]);
}

/** 每個檔案存不存在 */
export function filesExist(paths: string[]): Promise<boolean[]> {
  return invoke<boolean[]>("files_exist", { paths });
}
