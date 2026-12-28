import { ReactNode } from "react";
import { useEscape } from "./useEscape";

interface Props {
  title: string;
  /** 按右上角的「X」或 Esc 時；沒有時不顯示「X」，也不能用 Esc 關閉 */
  onClose?: () => void;
  /** 有別的窗口蓋在上面，Esc 要留給它 */
  covered?: boolean;
  children: ReactNode;
}

/** 有標題的浮動窗口，蓋住整個視窗。 */
export function Modal({ title, onClose, covered = false, children }: Props) {
  useEscape(covered ? undefined : onClose);
  return (
    <div className="dialog-backdrop">
      <div className="dialog modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="modal-header">
          <h2>{title}</h2>
          {onClose && (
            <button type="button" className="modal-close" aria-label="關閉" title="關閉" onClick={onClose}>
              ✕
            </button>
          )}
        </header>
        {children}
      </div>
    </div>
  );
}
