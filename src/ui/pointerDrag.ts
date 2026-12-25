/** 滑鼠移動超過這麼多像素才算開始拖動，避免點擊時手抖被當成拖動。 */
const DRAG_THRESHOLD_PX = 4;

interface DragHandlers {
  /** 開始拖動（移動超過門檻）時 */
  onStart?: (e: PointerEvent) => void;
  /** 拖動中，每次滑鼠移動 */
  onMove?: (e: PointerEvent) => void;
  /** 放開滑鼠。dragged 表示是否真的拖動過（沒有的話就是一次點擊） */
  onEnd?: (e: PointerEvent, dragged: boolean) => void;
}

/**
 * 從一次 pointerdown 開始追蹤拖動。監聽 window，滑鼠移出原本的元素也能繼續拖。
 * 只處理滑鼠左鍵。
 */
export function startPointerDrag(down: React.PointerEvent, handlers: DragHandlers) {
  if (down.button !== 0) return;
  const startX = down.clientX;
  const startY = down.clientY;
  let dragging = false;

  const move = (e: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      document.body.classList.add("is-dragging");
      handlers.onStart?.(e);
    }
    handlers.onMove?.(e);
  };
  const up = (e: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    document.body.classList.remove("is-dragging");
    handlers.onEnd?.(e, dragging);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
