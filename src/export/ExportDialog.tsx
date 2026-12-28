import { ReactNode } from "react";
import { Modal } from "../ui/Modal";
import { isValidFileName } from "./exportFile";

/** 匯出窗口裡填寫的內容 */
export interface ExportForm {
  /** 檔案名稱，不含副檔名 */
  name: string;
  /** 匯出位置；還沒選擇時是 null */
  directory: string | null;
}

interface Props {
  form: ExportForm;
  onChange: (changes: Partial<ExportForm>) => void;
  onBrowse: () => void;
  onExport: () => void;
  onClose: () => void;
  /** 有別的窗口蓋在上面 */
  covered: boolean;
}

/** 匯出窗口：決定檔案、影片和聲音的匯出設定。 */
export function ExportDialog({ form, onChange, onBrowse, onExport, onClose, covered }: Props) {
  const validName = isValidFileName(form.name);
  return (
    <Modal title="匯出" onClose={onClose} covered={covered}>
      <fieldset className="export-section">
        <legend>檔案</legend>
        <Field label="檔案名稱">
          <input
            type="text"
            className="text-input"
            aria-label="檔案名稱"
            aria-invalid={!validName}
            autoFocus
            spellCheck={false}
            value={form.name}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </Field>
        {!validName && (
          <p className="export-note">名稱不能是空的，也不能包含 \ / : * ? " &lt; &gt; | 或使用系統保留的名稱</p>
        )}
        <Field label="匯出位置">
          <span className="export-directory" title={form.directory ?? undefined}>
            {form.directory ?? "還沒選擇"}
          </span>
          <button type="button" className="button" onClick={onBrowse}>
            瀏覽...
          </button>
        </Field>
      </fieldset>
      <div className="dialog-buttons">
        <button
          type="button"
          className="button primary-button"
          disabled={!validName || form.directory === null}
          onClick={onExport}
        >
          匯出
        </button>
        <button type="button" className="button" onClick={onClose}>
          取消
        </button>
      </div>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="export-field">
      <span className="export-label">{label}</span>
      {children}
    </div>
  );
}
