import { useEffect } from "react";

/** 按 Esc 時呼叫 onEscape，其他地方就不會再收到。onEscape 是 undefined 時沒有作用。 */
export function useEscape(onEscape: (() => void) | undefined) {
  useEffect(() => {
    if (!onEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // 輸入法正在選字時，Esc 是給輸入法用的
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onEscape();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onEscape]);
}
