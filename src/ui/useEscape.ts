import { useEffect, useRef } from "react";

/** 目前開著的窗口，最後一個在最上面 */
const open: { current: () => void }[] = [];

/** 按 Esc 時呼叫 onEscape，其他地方就不會再收到。有好幾個窗口時只給最上面的。沒有 onEscape 時沒有作用。 */
export function useEscape(onEscape: (() => void) | undefined) {
  const handler = useRef<() => void>(() => {});
  handler.current = onEscape ?? (() => {});
  const enabled = onEscape !== undefined;

  useEffect(() => {
    if (!enabled) return;
    open.push(handler);
    const onKeyDown = (e: KeyboardEvent) => {
      // 輸入法正在選字時，Esc 是給輸入法用的
      if (e.key !== "Escape" || e.isComposing || open[open.length - 1] !== handler) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      handler.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      open.splice(open.indexOf(handler), 1);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [enabled]);
}
