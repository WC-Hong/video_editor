import { RefObject, useLayoutEffect, useState } from "react";

/** 影片在畫面上的位置和大小 */
export interface PreviewArea {
  /** 相對於外框的位置和大小（CSS 像素） */
  css: { left: number; top: number; width: number; height: number };
  /** 在視窗裡的位置和大小（實際的像素），和 Rust 的 Area 一致 */
  screen: { x: number; y: number; width: number; height: number };
}

/** 在外框裡放得下的最大 16:9，對齊實際的像素，Rust 畫的影片才會剛好填滿前端留出來的部分。 */
export function usePreviewArea(stage: RefObject<HTMLElement | null>): PreviewArea | null {
  const [area, setArea] = useState<PreviewArea | null>(null);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const update = () => {
      const ratio = window.devicePixelRatio;
      const box = el.getBoundingClientRect();
      const unit = Math.min(box.width / 16, box.height / 9);
      if (unit <= 0) return;
      const width = Math.max(1, Math.round(unit * 16 * ratio));
      const height = Math.max(1, Math.round(unit * 9 * ratio));
      const x = Math.round((box.left + box.width / 2) * ratio - width / 2);
      const y = Math.round((box.top + box.height / 2) * ratio - height / 2);
      setArea({
        css: { left: x / ratio - box.left, top: y / ratio - box.top, width: width / ratio, height: height / ratio },
        screen: { x, y, width, height },
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    // 移到縮放比例不同的螢幕時，外框的大小可能不變
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [stage]);
  return area;
}
