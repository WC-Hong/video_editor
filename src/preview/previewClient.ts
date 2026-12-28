import { invoke } from "@tauri-apps/api/core";
import { ColorAdjustment } from "../color/color";
import { Clip, Timeline } from "../editor/timeline";
import { Asset } from "../library/asset";

/** 傳給 Rust 的編輯區快照（ADR 0002）。軌道由上到下排列。 */
export interface TimelineSnapshot {
  tracks: { clips: ClipSnapshot[] }[];
}

interface ClipSnapshot extends Pick<Clip, "type" | "start" | "sourceStart" | "duration" | "audioDetached"> {
  path: string;
  color?: ColorSnapshot;
}

/** 要套用的色彩調整，和 Rust 的 Adjustment 一致 */
interface ColorSnapshot extends Omit<ColorAdjustment, "lut" | "lutEnabled" | "lutStrength"> {
  lut: { path: string; strength: number } | null;
}

function toColorSnapshot({ lut, lutEnabled, lutStrength, ...rest }: ColorAdjustment): ColorSnapshot {
  return { lut: lut && lutEnabled ? { path: lut.path, strength: lutStrength } : null, ...rest };
}

export function toSnapshot(timeline: Timeline, assets: Map<string, Asset>): TimelineSnapshot {
  return {
    tracks: timeline.tracks.map((track) => ({
      clips: track.clips.flatMap((clip) => {
        const asset = assets.get(clip.assetId);
        if (!asset) return [];
        const { type, start, sourceStart, duration, audioDetached, color } = clip;
        // 遺失的素材不給路徑：Rust 直接當成黑屏和無聲，不用每次都去找檔案（網路磁碟離線時會很慢）
        const path = asset.missing ? "" : asset.path;
        return [
          { path, type, start, sourceStart, duration, audioDetached, color: color && toColorSnapshot(color) },
        ];
      }),
    })),
  };
}

/** 混音用的快照：和色彩無關，只改變顏色時內容不變。 */
export function toAudioSnapshot(snapshot: TimelineSnapshot): TimelineSnapshot {
  return {
    tracks: snapshot.tracks.map(({ clips }) => ({ clips: clips.map(({ color: _color, ...clip }) => clip) })),
  };
}

/** 要顯示的畫面：時間點、是不是正在播放，以及影片在視窗裡的位置（實際的像素） */
export interface FrameRequest {
  time: number;
  playing: boolean;
  area: { x: number; y: number; width: number; height: number };
}

/**
 * 請 Rust 合成並顯示畫面。同一時間最多一個請求：前一個還沒顯示時，只記住最新的請求和快照，
 * 中間的直接跳過，畫面來不及產生時就跳幀，不會越積越多，快照也一定依照順序送到。
 */
export class FrameRequester {
  private inFlight = false;
  private pending: FrameRequest | null = null;
  /** 還沒送給 Rust 的快照 */
  private unsent: TimelineSnapshot | null = null;

  /** 換成新的快照，下一個畫面請求會先把它送給 Rust。 */
  setTimeline(snapshot: TimelineSnapshot) {
    this.unsent = snapshot;
  }

  request(frame: FrameRequest) {
    if (this.inFlight) {
      this.pending = frame;
      return;
    }
    void this.show(frame);
  }

  private async show(frame: FrameRequest) {
    this.inFlight = true;
    try {
      const snapshot = this.unsent;
      if (snapshot) {
        this.unsent = null;
        await invoke("set_timeline", { snapshot });
      }
      await invoke("show_frame", { ...frame });
    } catch (e) {
      console.error("合成畫面失敗", e);
    } finally {
      this.inFlight = false;
      const next = this.pending;
      this.pending = null;
      if (next !== null) this.request(next);
    }
  }
}
