import { ReactNode } from "react";

interface ControlButtonProps {
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: ReactNode;
}

/** 播放按鈕列上的按鈕。 */
export function ControlButton({ label, shortcut, onClick, children }: ControlButtonProps) {
  return (
    <button
      type="button"
      className="control-button"
      title={shortcut ? `${label}（${shortcut}）` : label}
      aria-label={label}
      // 不拿焦點，按空白鍵時才不會同時觸發按鈕
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
