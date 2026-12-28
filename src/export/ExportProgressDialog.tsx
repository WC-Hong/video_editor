import { useEffect, useState } from "react";
import { Modal } from "../ui/Modal";

interface Props {
  /** 0~100 的整數 */
  percent: number;
  onCancel: () => void;
}

/** 匯出進度窗口。匯出期間，「取消」是唯一能操作的東西。 */
export function ExportProgressDialog({ percent, onCancel }: Props) {
  const [cancelling, setCancelling] = useState(false);

  // 只留下操作「取消」按鈕需要的按鍵，其他的（包括 F5 重新載入）都沒有作用
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const forButton = !e.ctrlKey && !e.altKey && !e.metaKey && ["Tab", "Enter", " "].includes(e.key);
      if (forButton) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <Modal title="匯出中">
      <div className="export-percent">{percent}%</div>
      <div
        className="export-progress"
        role="progressbar"
        aria-label="匯出進度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div style={{ width: `${percent}%` }} />
      </div>
      <div className="dialog-buttons">
        <button
          type="button"
          className="button"
          disabled={cancelling}
          onClick={() => {
            setCancelling(true);
            onCancel();
          }}
        >
          取消
        </button>
      </div>
    </Modal>
  );
}
