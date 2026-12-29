import { invoke } from "@tauri-apps/api/core";
import { nextIdNumber } from "../nextId";

/** 匯入素材庫的一個影片檔。素材庫只記錄原始檔路徑，不複製檔案。 */
export interface Asset {
  id: string;
  path: string;
  name: string;
  /** 秒 */
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** 第一幀縮圖（data URL） */
  thumbnail: string;
  /** 開啟專案時找不到原始檔。relativeTarget 是專案檔的相對位置指向的地方，重新儲存時要保留。 */
  missing?: { relativeTarget: string | null };
}

interface LoadedAsset {
  path: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbnail: string;
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** 這些檔案的檔名，同一個檔案只列一次。Windows 的路徑不分大小寫。 */
export function uniqueFileNames(paths: string[]): string[] {
  const names = new Map<string, string>();
  for (const path of paths) {
    const key = path.toLowerCase();
    if (!names.has(key)) names.set(key, fileName(path));
  }
  return [...names.values()];
}

/** 還沒加進媒體庫、沒有 id 的素材 */
type NewAsset = Omit<Asset, "id">;

/** 把匯入的素材加進媒體庫，給它們新的 id。 */
export function addAssets(assets: Asset[], added: NewAsset[]): Asset[] {
  const first = nextIdNumber(assets.map((a) => a.id));
  return [...assets, ...added.map((asset, i) => ({ ...asset, id: `asset-${first + i}` }))];
}

export function loadAsset(path: string): Promise<LoadedAsset> {
  return invoke<LoadedAsset>("load_asset", { path });
}

/** 讀取一批檔案，回傳成功的素材和被略過的檔名。 */
export async function loadAssets(paths: string[]): Promise<{ loaded: NewAsset[]; skipped: string[] }> {
  const results = await Promise.allSettled(paths.map(loadAsset));
  const loaded: NewAsset[] = [];
  const skipped: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      loaded.push({ ...result.value, name: fileName(paths[i]) });
    } else {
      skipped.push(fileName(paths[i]));
    }
  });
  return { loaded, skipped };
}

/** 秒數顯示成 m:ss 或 h:mm:ss。 */
export function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
