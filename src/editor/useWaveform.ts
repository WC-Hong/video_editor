import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Asset } from "../library/asset";

/** 每個素材的波形，每個路徑只算一次；計算失敗時是 null */
const cache = new Map<string, Promise<Uint8Array | null>>();

/** 開啟專案時清掉，素材檔案改變時才會看到新的內容。 */
export function clearWaveforms() {
  cache.clear();
}

async function loadWaveform(path: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await invoke<ArrayBuffer>("asset_waveform", { path }));
  } catch (e) {
    console.error("計算波形失敗", e);
    return null;
  }
}

function waveformOf(path: string): Promise<Uint8Array | null> {
  let waveform = cache.get(path);
  if (!waveform) {
    waveform = loadWaveform(path);
    cache.set(path, waveform);
  }
  return waveform;
}

/** 整個素材的波形；還沒算好、計算失敗或素材遺失時是 null。 */
export function useWaveform(asset: Asset | undefined): Uint8Array | null {
  const path = asset?.missing ? undefined : asset?.path;
  const [loaded, setLoaded] = useState<{ path: string; peaks: Uint8Array | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void waveformOf(path).then((peaks) => {
      if (!cancelled) setLoaded({ path, peaks });
    });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return loaded && loaded.path === path ? loaded.peaks : null;
}
