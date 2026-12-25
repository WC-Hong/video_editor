import { useCallback } from "react";

/**
 * 回傳一個 pointerdown handler：按住分隔線拖動時，把滑鼠位置交給 onMove。
 * 用 pointer capture，滑鼠移出分隔線也能繼續拖。
 */
export function useSplitterDrag(onMove: (e: PointerEvent) => void) {
  return useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      document.body.classList.add("is-resizing");

      const up = (ev: PointerEvent) => {
        target.releasePointerCapture(ev.pointerId);
        target.removeEventListener("pointermove", onMove);
        target.removeEventListener("pointerup", up);
        target.removeEventListener("pointercancel", up);
        document.body.classList.remove("is-resizing");
      };
      target.addEventListener("pointermove", onMove);
      target.addEventListener("pointerup", up);
      target.addEventListener("pointercancel", up);
    },
    [onMove],
  );
}
