import { invoke } from "@tauri-apps/api/core";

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

let nextAssetId = 1;

/** 讀取一批檔案，回傳成功的素材和被略過的檔名。 */
export async function loadAssets(paths: string[]): Promise<{ loaded: Asset[]; skipped: string[] }> {
  const results = await Promise.allSettled(
    paths.map((path) => invoke<LoadedAsset>("load_asset", { path })),
  );
  const loaded: Asset[] = [];
  const skipped: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      loaded.push({ ...result.value, id: `asset-${nextAssetId++}`, name: fileName(paths[i]) });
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
