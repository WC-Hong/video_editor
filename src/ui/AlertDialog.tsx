import { useEffect } from "react";

/** 警告視窗：只有一個「確定」按鈕，按 Enter 或 Esc 也會關閉。 */
export function AlertDialog({ message, onClose }: { message: string; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="alertdialog" aria-label={message}>
        <p>{message}</p>
        <button type="button" className="button" autoFocus onClick={onClose}>
          確定
        </button>
      </div>
    </div>
  );
}
