import { useEffect, useState } from "react";

/** 滑鼠靜止多久算閒置 */
const IDLE_MS = 3000;

/** `active` 時，滑鼠靜止 3 秒後回傳 true，動滑鼠就變回 false。 */
export function usePointerIdle(active: boolean): boolean {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    if (!active) return;
    let timer = 0;
    let last: { x: number; y: number } | null = null;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    const onPointer = (e: PointerEvent) => {
      // 按鈕列隱藏時瀏覽器會補發一次 pointermove，位置沒變就不算動滑鼠
      const moved = !last || last.x !== e.clientX || last.y !== e.clientY;
      last = { x: e.clientX, y: e.clientY };
      if (e.type === "pointermove" && !moved) return;
      setIdle(false);
      restart();
    };
    restart();
    window.addEventListener("pointermove", onPointer);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      setIdle(false);
    };
  }, [active]);

  return idle;
}
