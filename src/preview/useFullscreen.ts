import { useCallback, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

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
