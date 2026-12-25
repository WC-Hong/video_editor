import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** 滑鼠靜止多久後隱藏按鈕列和指標 */
const IDLE_MS = 3000;

/** 全螢幕預覽：讓視窗佔滿整個螢幕，離開時恢復成原本的大小和位置。 */
export function useFullscreen() {
  const [fullscreen, setFullscreen] = useState(false);

  const change = useCallback((next: boolean) => {
    setFullscreen(next);
    getCurrentWindow()
      .setFullscreen(next)
      .catch((e) => {
        console.error("切換全螢幕失敗", e);
        setFullscreen(!next);
      });
  }, []);
  const toggle = useCallback(() => change(!fullscreen), [change, fullscreen]);
  const exit = useCallback(() => change(false), [change]);

  return { fullscreen, toggle, exit };
}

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
