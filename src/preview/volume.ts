/** 音量控制器的狀態。只影響預覽時聽到的音量，不改變片段。 */
export interface VolumeState {
  /** 音量條的位置 0~100；靜音時保留靜音前的音量 */
  level: number;
  muted: boolean;
}

export const MAX_LEVEL = 100;
/** 音量條在 0 時點喇叭，恢復成這個音量 */
const RESTORED_LEVEL = 50;

export const DEFAULT_VOLUME: VolumeState = { level: MAX_LEVEL, muted: false };

/** 實際聽到的音量 0~100，也是音量控制器顯示的數字；靜音時是 0。 */
export function audibleLevel({ level, muted }: VolumeState): number {
  return muted ? 0 : level;
}

/** 拖動音量條：使用新的音量，並解除靜音。 */
export function setLevel(state: VolumeState, level: number): VolumeState {
  return { ...state, level, muted: false };
}

/** 點喇叭：有聲音時靜音，沒有聲音時恢復。 */
export function toggleMute(state: VolumeState): VolumeState {
  if (audibleLevel(state) > 0) return { ...state, muted: true };
  return { level: state.level || RESTORED_LEVEL, muted: false };
}

export function serializeVolume(state: VolumeState): string {
  return JSON.stringify(state);
}

/** 還原儲存的狀態；沒有儲存或內容無效時使用預設值。 */
export function parseVolume(saved: string | null): VolumeState {
  try {
    const { level, muted } = JSON.parse(saved ?? "") as Partial<VolumeState>;
    if (typeof level === "number" && level >= 0 && level <= MAX_LEVEL && typeof muted === "boolean") {
      return { level, muted };
    }
  } catch {
    // 不是 JSON，當作沒有儲存
  }
  return DEFAULT_VOLUME;
}
