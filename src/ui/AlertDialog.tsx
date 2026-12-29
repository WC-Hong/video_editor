import { Dialog } from "./Dialog";

/** 警告視窗：只有一個「確定」按鈕，按 Enter 或 Esc 也會關閉。 */
export function AlertDialog({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <Dialog message={message} onEscape={onClose}>
      <button type="button" className="button" autoFocus onClick={onClose}>
        確定
      </button>
    </Dialog>
  );
}
