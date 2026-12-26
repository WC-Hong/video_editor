import { ReactNode, useEffect } from "react";

interface Props {
  message: string;
  /** 按 Esc 時 */
  onEscape: () => void;
  /** 對話框的按鈕 */
  children: ReactNode;
}

/** 蓋住整個視窗的對話框，回答之前不能操作其他東西。 */
export function Dialog({ message, onEscape, children }: Props) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onEscape();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onEscape]);

  return (
    // 點對話框以外的地方時，焦點留在按鈕上，仍可以按 Enter
    <div className="dialog-backdrop" onMouseDown={(e) => e.preventDefault()}>
      <div className="dialog" role="alertdialog" aria-label={message}>
        <p>{message}</p>
        <div className="dialog-buttons">{children}</div>
      </div>
    </div>
  );
}
