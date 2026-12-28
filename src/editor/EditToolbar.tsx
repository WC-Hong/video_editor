import { ReactNode } from "react";

export interface ToolbarAction {
  onClick: () => void;
  disabled?: boolean;
}

export interface EditToolbarProps {
  undo: ToolbarAction;
  redo: ToolbarAction;
  split: ToolbarAction;
  deleteLeft: ToolbarAction;
  deleteRight: ToolbarAction;
  remove: ToolbarAction;
  /** 只有選取影片片段時才有 */
  picture?: Record<"crop" | "freeze" | "mirrorX" | "mirrorY" | "rotate", ToolbarAction>;
  /** 只有選取片段時才有；active 是片段正在倒放 */
  reverse?: ToolbarAction & { active: boolean };
}

/** 時間尺上方的圖示按鈕。 */
export function EditToolbar(props: EditToolbarProps) {
  const { undo, redo, split, deleteLeft, deleteRight, remove, picture, reverse } = props;
  return (
    <div className="edit-toolbar" role="toolbar" aria-label="編輯工具列">
      <Tool label="復原" shortcut="Ctrl+Z" {...undo}>
        <path d="M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-4" />
      </Tool>
      <Tool label="重做" shortcut="Ctrl+Shift+Z" {...redo}>
        <path d="M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h4" />
      </Tool>
      <span className="edit-toolbar-divider" />
      <Tool label="分割" shortcut="Ctrl+B" {...split}>
        <path d="M12 3v18M8 7H4v10h4M16 7h4v10h-4" />
      </Tool>
      <Tool label="分割並刪除左邊" {...deleteLeft}>
        <path d="M12 3v18M16 7h4v10h-4" />
        <path strokeDasharray="2 2.4" d="M8 7H4v10h4" />
      </Tool>
      <Tool label="分割並刪除右邊" {...deleteRight}>
        <path d="M12 3v18M8 7H4v10h4" />
        <path strokeDasharray="2 2.4" d="M16 7h4v10h-4" />
      </Tool>
      <Tool label="刪除" shortcut="Del" {...remove}>
        <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
      </Tool>
      {(picture || reverse) && <span className="edit-toolbar-divider" />}
      {picture && (
        <>
          {/* 裁切中再按一次是完成，不能被當成點到外面 */}
          <Tool label="裁切" crop {...picture.crop}>
            <path d="M7 2v15h15M2 7h15v15" />
          </Tool>
          <Tool label="定鏡" {...picture.freeze}>
            <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5" />
          </Tool>
        </>
      )}
      {reverse && (
        <Tool label={reverse.active ? "取消倒放" : "倒放"} {...reverse}>
          <path d="M11 6L4 12l7 6zM20 6l-7 6 7 6z" />
        </Tool>
      )}
      {picture && (
        <>
          <Tool label="水平鏡像" {...picture.mirrorX}>
            <path d="M12 3v18" strokeDasharray="2 2.4" />
            <path d="M9 6v12H3zM15 6v12h6z" />
          </Tool>
          <Tool label="垂直鏡像" {...picture.mirrorY}>
            <path d="M3 12h18" strokeDasharray="2 2.4" />
            <path d="M6 9h12V3zM6 15h12v6z" />
          </Tool>
          <Tool label="右旋 90 度" {...picture.rotate}>
            <path d="M4 11h10v10H4zM9 6h5a5 5 0 0 1 5 5v2M16 10.5l3 3 3-3" />
          </Tool>
        </>
      )}
    </div>
  );
}

interface ToolProps extends ToolbarAction {
  label: string;
  shortcut?: string;
  active?: boolean;
  crop?: boolean;
  /** 圖示的線條，24×24 */
  children: ReactNode;
}

function Tool({ label, shortcut, active, crop, disabled, onClick, children }: ToolProps) {
  return (
    // 停用的按鈕不會顯示提示，所以放在外面
    <span title={shortcut ? `${label}（${shortcut}）` : label} data-crop={crop ? "" : undefined}>
      <button
        type="button"
        className="edit-tool"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        // 不拿焦點，按空白鍵時才不會同時觸發按鈕
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          {children}
        </svg>
      </button>
    </span>
  );
}
