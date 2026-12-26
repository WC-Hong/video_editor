import { useCallback } from "react";
import { Dialog } from "../ui/Dialog";

export type UnsavedAnswer = "save" | "discard" | "cancel";

interface Props {
  /** 專案名稱 */
  name: string;
  onAnswer: (answer: UnsavedAnswer) => void;
}

/** 開啟別的專案或關閉視窗之前，詢問要不要儲存修改。按 Esc 等於取消。 */
export function UnsavedDialog({ name, onAnswer }: Props) {
  const cancel = useCallback(() => onAnswer("cancel"), [onAnswer]);
  return (
    <Dialog message={`要儲存對「${name}」的修改嗎？`} onEscape={cancel}>
      <button type="button" className="button" autoFocus onClick={() => onAnswer("save")}>
        儲存
      </button>
      <button type="button" className="button" onClick={() => onAnswer("discard")}>
        不儲存
      </button>
      <button type="button" className="button" onClick={cancel}>
        取消
      </button>
    </Dialog>
  );
}
