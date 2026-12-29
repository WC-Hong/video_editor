import { FileButton, FileButtonProps } from "./FileButton";

interface Props extends FileButtonProps {
  /** 軌道上有片段，可以匯出 */
  canExport: boolean;
  onExport: () => void;
}

/** 專案列：視窗最上方的橫列，左邊是檔案按鈕，匯出按鈕緊接在它旁邊。 */
export function ProjectBar({ canExport, onExport, ...file }: Props) {
  return (
    <header className="project-bar" aria-label="專案列">
      <FileButton {...file} />
      <button
        type="button"
        className="button primary-button"
        disabled={!canExport}
        // 不拿焦點，按空白鍵時才不會同時觸發按鈕
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onExport}
      >
        匯出
      </button>
    </header>
  );
}
