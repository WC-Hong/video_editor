import { useEffect, useState } from "react";
import { VolumeState, parseVolume, serializeVolume } from "./volume";

const STORAGE_KEY = "preview-volume";

/** 音量和靜音狀態，存在本機。每次改變時就儲存，不等到關閉程式。 */
export function useVolume() {
  const [volume, setVolume] = useState<VolumeState>(() => parseVolume(localStorage.getItem(STORAGE_KEY)));
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, serializeVolume(volume));
  }, [volume]);
  return [volume, setVolume] as const;
}
