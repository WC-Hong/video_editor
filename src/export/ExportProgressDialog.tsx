import { Modal } from "../ui/Modal";

/** 匯出進度窗口。percent 是 0~100 的整數。 */
export function ExportProgressDialog({ percent }: { percent: number }) {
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
    </Modal>
  );
}
