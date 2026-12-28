import { RefObject, useLayoutEffect, useState } from "react";
import { FRAME, Point, Size } from "../shape/shape";

/** 影片在畫面上的位置，用來把控制點疊在影片上面。單位是 CSS 像素，相對於外框的左上角 */
export interface PreviewView {
  /** 影片的中心 */
  center: Point;
  /** 1920×1080 的畫面裡的 1，是幾個像素 */
  unit: number;
  /** 外框的大小 */
  size: Size;
}

interface PreviewArea {
  view: PreviewView;
  /** 影片在視窗裡的位置和大小（實際的像素），和 Rust 的 Area 一致 */
  screen: { x: number; y: number; width: number; height: number };
}

/**
 * 在外框裡（四周留下 margin）放得下的最大 16:9，對齊實際的像素，
 * Rust 畫的影片才會剛好填滿前端留出來的部分。
 */
export function usePreviewArea(stage: RefObject<HTMLElement | null>, margin: number): PreviewArea | null {
  const [area, setArea] = useState<PreviewArea | null>(null);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const update = () => {
      const ratio = window.devicePixelRatio;
      const box = el.getBoundingClientRect();
      const unit = Math.min((box.width - margin * 2) / FRAME.width, (box.height - margin * 2) / FRAME.height);
      if (unit <= 0) return;
      const width = Math.max(1, Math.round(unit * FRAME.width * ratio));
      const height = Math.max(1, Math.round(unit * FRAME.height * ratio));
      const x = Math.round((box.left + box.width / 2) * ratio - width / 2);
      const y = Math.round((box.top + box.height / 2) * ratio - height / 2);
      setArea({
        view: {
          center: { x: (x + width / 2) / ratio - box.left, y: (y + height / 2) / ratio - box.top },
          unit: width / ratio / FRAME.width,
          size: { width: box.width, height: box.height },
        },
        screen: { x, y, width, height },
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    update();
    // 移到縮放比例不同的螢幕時，外框的大小可能不變
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [stage, margin]);
  return area;
}
