import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Asset } from "../library/asset";

/** 幀圖高度（像素），請 Rust 產生的縮圖高度 */
export const FILMSTRIP_HEIGHT = 56;
/** 縮圖時間點的精度（秒）：縮放時相近的時間點可以共用快取 */
const TIME_QUANTUM = 0.1;
/** 縮放停下來之後才去要新的縮圖 */
const FETCH_DELAY_MS = 150;

/** 已經取得的縮圖：`路徑|時間` → data URL */
const cache = new Map<string, string>();
const key = (path: string, time: number) => `${path}|${time.toFixed(2)}`;

export function quantizeTime(time: number): number {
  return Math.round(time / TIME_QUANTUM) * TIME_QUANTUM;
}

/**
 * 回傳每個時間點的縮圖；還沒取得的先用素材的第一幀縮圖代替，背景向 Rust 要。
 * `times` 要先用 quantizeTime 處理過。
 */
export function useFilmstrip(asset: Asset | undefined, times: number[]): string[] {
  const [, setVersion] = useState(0);
  const timesKey = times.join(",");

  useEffect(() => {
    if (!asset) return;
    const missing = [...new Set(times)].filter((t) => !cache.has(key(asset.path, t))).sort((a, b) => a - b);
    if (missing.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const images = await invoke<string[]>("asset_thumbnails", {
          path: asset.path,
          times: missing,
          height: Math.round(FILMSTRIP_HEIGHT * window.devicePixelRatio),
        });
        images.forEach((img, i) => cache.set(key(asset.path, missing[i]), img));
        if (!cancelled) setVersion((v) => v + 1);
      } catch (e) {
        console.error("取得幀圖失敗", e);
      }
    }, FETCH_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // timesKey 代表 times 的內容
  }, [asset, timesKey]);

  if (!asset) return [];
  return times.map((t) => cache.get(key(asset.path, t)) ?? asset.thumbnail);
}
