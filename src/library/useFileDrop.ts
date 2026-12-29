import { RefObject, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

/** 從 Windows 檔案總管把檔案拖進 ref 的範圍。回傳現在是不是正拖在範圍裡。 */
export function useFileDrop(ref: RefObject<HTMLElement | null>, onDrop: (paths: string[]) => void): boolean {
  const [hover, setHover] = useState(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  // Tauri 的 drag-drop 事件給的是實體像素座標
  useEffect(() => {
    const inside = (pos: { x: number; y: number }) => {
      const rect = ref.current?.getBoundingClientRect();
      if (!rect) return false;
      const x = pos.x / window.devicePixelRatio;
      const y = pos.y / window.devicePixelRatio;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "over" || payload.type === "enter") {
        setHover(inside(payload.position));
      } else if (payload.type === "drop") {
        setHover(false);
        if (inside(payload.position) && payload.paths.length > 0) onDropRef.current(payload.paths);
      } else {
        setHover(false);
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, [ref]);

  return hover;
}
