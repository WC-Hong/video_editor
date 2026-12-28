import { useEffect, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Asset } from "../library/asset";

/** 幀圖高度（像素），請 Rust 產生的縮圖高度 */
export const FILMSTRIP_HEIGHT = 56;
/** 縮放停下來之後才去要新的縮圖 */
const FETCH_DELAY_MS = 150;

/** 已經取得的縮圖：路徑 → (`時間` → data URL) */
const cache = new Map<string, Map<string, string>>();
const key = (time: number) => time.toFixed(2);
/** 用來取消要求的編號 */
let nextRequest = 0;

/** 開啟專案時清掉，素材檔案改變時才會看到新的內容。 */
export function clearFilmstrips() {
  cache.clear();
}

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

/**
 * 回傳每個時間點的縮圖；還沒取得的先用已取得裡時間最接近的那張代替（都沒有就用第一幀），背景向 Rust 要。遺失的素材沒有縮圖。
 * `times` 要先用 filmstripTime 處理過。
 */
export function useFilmstrip(asset: Asset | undefined, times: number[]): string[] {
  const [, setVersion] = useState(0);
  const timesKey = times.join(",");

  useEffect(() => {
    if (!asset || asset.missing) return;
    const entries = cacheOf(asset.path);
    const missing = [...new Set(times)].filter((t) => !entries.has(key(t))).sort((a, b) => a - b);
    if (missing.length === 0) return;
    let cancelled = false;
    let request: number | null = null;
    const timer = window.setTimeout(async () => {
      request = nextRequest++;
      const onReady = new Channel<[number, string]>();
      onReady.onmessage = ([i, image]) => {
        entries.set(key(missing[i]), image);
        if (!cancelled) setVersion((v) => v + 1);
      };
      try {
        await invoke("asset_thumbnails", {
          request,
          path: asset.path,
          times: missing,
          height: Math.round(FILMSTRIP_HEIGHT * window.devicePixelRatio),
          onReady,
        });
      } catch (e) {
        console.error("取得幀圖失敗", e);
      }
    }, FETCH_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (request !== null) void invoke("cancel_thumbnails", { request });
    };
    // timesKey 代表 times 的內容
  }, [asset, timesKey]);

  if (!asset || asset.missing) return [];
  const entries = cacheOf(asset.path);
  return times.map((t) => entries.get(key(t)) ?? nearest(entries, t) ?? asset.thumbnail);
}
