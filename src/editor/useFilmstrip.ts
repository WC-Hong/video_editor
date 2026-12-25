import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Asset } from "../library/asset";

/** 幀圖高度（像素），請 Rust 產生的縮圖高度 */
export const FILMSTRIP_HEIGHT = 56;
/** 縮圖時間點的精度（秒）：縮放時相近的時間點可以共用快取 */
const TIME_QUANTUM = 0.1;
/** 縮放停下來之後才去要新的縮圖 */
const FETCH_DELAY_MS = 150;

/** 已經取得的縮圖：路徑 → (`時間` → data URL) */
const cache = new Map<string, Map<string, string>>();
const key = (time: number) => time.toFixed(2);

function cacheOf(path: string): Map<string, string> {
  let entries = cache.get(path);
  if (!entries) {
    entries = new Map();
    cache.set(path, entries);
  }
  return entries;
}

/** 已取得的縮圖裡，時間最接近 `time` 的那張 */
function nearest(entries: Map<string, string>, time: number): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const [t, img] of entries) {
    const distance = Math.abs(Number(t) - time);
    if (distance < bestDistance) {
      best = img;
      bestDistance = distance;
    }
  }
  return best;
}

export function quantizeTime(time: number): number {
  return Math.round(time / TIME_QUANTUM) * TIME_QUANTUM;
}

/**
 * 回傳每個時間點的縮圖；還沒取得的先用已取得裡時間最接近的那張代替（都沒有就用第一幀），背景向 Rust 要。
 * `times` 要先用 quantizeTime 處理過。
 */
export function useFilmstrip(asset: Asset | undefined, times: number[]): string[] {
  const [, setVersion] = useState(0);
  const timesKey = times.join(",");

  useEffect(() => {
    if (!asset) return;
    const entries = cacheOf(asset.path);
    const missing = [...new Set(times)].filter((t) => !entries.has(key(t))).sort((a, b) => a - b);
    if (missing.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const images = await invoke<string[]>("asset_thumbnails", {
          path: asset.path,
          times: missing,
          height: Math.round(FILMSTRIP_HEIGHT * window.devicePixelRatio),
        });
        images.forEach((img, i) => entries.set(key(missing[i]), img));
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
  const entries = cacheOf(asset.path);
  return times.map((t) => entries.get(key(t)) ?? nearest(entries, t) ?? asset.thumbnail);
}
