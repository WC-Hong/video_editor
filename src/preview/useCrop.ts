import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Timeline, cropClip, findClip } from "../editor/timeline";
import { Crop, FULL_CROP, NO_TRANSFORM, clipBox, fromSeenCrop, toSeenCrop, uncropped } from "../shape/shape";
import { SourceSize, showUncropped } from "./pick";

/** 正在裁切的片段。crop 是目前的框，以看到的完整畫面為 1；initial 是開始時的框 */
interface Cropping {
  clipId: string;
  crop: Crop;
  initial: Crop;
}

interface Options {
  timeline: Timeline;
  sizeOf: SourceSize;
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  onStart: () => void;
}

/** 裁切模式：完成前只改變預覽，按 Enter 或點影片外面時才寫進編輯區。 */
export function useCrop({ timeline, sizeOf, onEdit, onStart }: Options) {
  const [cropping, setCropping] = useState<Cropping | null>(null);
  const latest = useRef({ cropping, timeline, sizeOf });
  latest.current = { cropping, timeline, sizeOf };

  const start = (clipId: string) => {
    const clip = findClip(timeline, clipId)?.clip;
    if (!clip) return;
    onStart();
    const crop = toSeenCrop(clip.crop ?? FULL_CROP, clip.transform ?? NO_TRANSFORM);
    setCropping({ clipId, crop, initial: crop });
  };

  const cancel = useCallback(() => setCropping(null), []);
  const done = useCallback(() => {
    const { cropping, timeline, sizeOf } = latest.current;
    if (!cropping) return;
    // 立刻更新，同一下點擊的其他動作才會看到裁切後的片段
    flushSync(() => {
      setCropping(null);
      // 沒有拖動過時，重新計算的誤差不能變成一步復原
      if (cropping.crop === cropping.initial) return;
      const clip = findClip(timeline, cropping.clipId)?.clip;
      const source = clip && sizeOf(clip.assetId);
      if (!source) return;
      const crop = fromSeenCrop(cropping.crop, clip.transform ?? NO_TRANSFORM);
      onEdit((t) => cropClip(t, clip.id, crop, source));
    });
  }, [onEdit]);

  const active = cropping !== null;
  useEffect(() => {
    if (!active) return;
    // 比其他人先收到：先完成裁切，那一下點擊再照常作用
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest("[data-crop]")) done();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // 裁切時其他快捷鍵都沒有作用
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.isComposing) return;
      if (e.key === "Enter") done();
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, done, cancel]);

  const clip = cropping && findClip(timeline, cropping.clipId)?.clip;
  const source = clip && sizeOf(clip.assetId);
  const clipId = cropping?.clipId;
  /** 裁切時的預覽要顯示的編輯區 */
  const shown = useMemo(
    () => (clipId && source ? showUncropped(timeline, clipId, source) : timeline),
    [timeline, clipId, source],
  );

  return {
    shown,
    active,
    start,
    done,
    /** 傳給預覽區；沒有在裁切時是 undefined */
    editor: cropping && clip && source && {
      picture: clipBox({ transform: uncropped(clip, source) }, source),
      crop: cropping.crop,
      onChange: (crop: Crop) => setCropping({ ...cropping, crop }),
      onReset: () => setCropping({ ...cropping, crop: FULL_CROP }),
      onDone: done,
      onCancel: cancel,
    },
  };
}
