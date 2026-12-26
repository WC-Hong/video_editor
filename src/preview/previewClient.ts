import { invoke } from "@tauri-apps/api/core";
import { Clip, Timeline } from "../editor/timeline";
import { Asset } from "../library/asset";

/** 傳給 Rust 的編輯區快照（ADR 0002）。軌道由上到下排列。 */
export interface TimelineSnapshot {
  tracks: {
    clips: (Pick<Clip, "type" | "start" | "sourceStart" | "duration" | "audioDetached"> & { path: string })[];
  }[];
}

export function toSnapshot(timeline: Timeline, assets: Map<string, Asset>): TimelineSnapshot {
  return {
    tracks: timeline.tracks.map((track) => ({
      clips: track.clips.flatMap((clip) => {
        const asset = assets.get(clip.assetId);
        if (!asset) return [];
        const { type, start, sourceStart, duration, audioDetached } = clip;
        // 遺失的素材不給路徑：Rust 直接當成黑屏和無聲，不用每次都去找檔案（網路磁碟離線時會很慢）
        return [{ path: asset.missing ? "" : asset.path, type, start, sourceStart, duration, audioDetached }];
      }),
    })),
  };
}

/**
 * 向 Rust 要合成畫面。同一時間最多一個請求：前一個還沒回來時，只記住最新的時間點，
 * 中間的時間點直接跳過，畫面來不及產生時就跳幀，不會越積越多。
 */
export class FrameRequester {
  private inFlight = false;
  private pending: number | null = null;
  private snapshotSent: Promise<unknown> = Promise.resolve();

  constructor(private readonly draw: (frame: ImageBitmap) => void) {}

  /** 更新 Rust 端的快照；之後的畫面請求會等它送到。 */
  setTimeline(snapshot: TimelineSnapshot) {
    this.snapshotSent = invoke("set_timeline", { snapshot }).catch((e) => console.error("更新快照失敗", e));
  }

  request(time: number) {
    if (this.inFlight) {
      this.pending = time;
      return;
    }
    void this.render(time);
  }

  private async render(time: number) {
    this.inFlight = true;
    try {
      await this.snapshotSent;
      const jpeg = await invoke<ArrayBuffer>("render_frame", { time });
      const frame = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
      this.draw(frame);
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
