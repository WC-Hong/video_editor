import { useCallback, useState } from "react";
import { ContextMenu } from "../ui/ContextMenu";

interface Props {
  /** 專案名稱，不含副檔名 */
  name: string;
  onSave: () => void;
  onOpen: () => void;
}

/** 專案列：視窗最上方的橫列，左邊是檔案按鈕。 */
export function ProjectBar({ name, onSave, onOpen }: Props) {
  /** 檔案選單的位置；沒有打開時是 null */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  return (
    <header className="project-bar" aria-label="專案列">
      <button
        type="button"
        className="button file-button"
        title={name}
        aria-haspopup="menu"
        // 不拿焦點，按空白鍵時才不會同時觸發按鈕
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const { left, bottom } = e.currentTarget.getBoundingClientRect();
          setMenu({ x: left, y: bottom + 4 });
        }}
      >
        <span className="file-button-name">{name}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            { label: "儲存", shortcut: "Ctrl+S", onSelect: onSave },
            { label: "開啟", shortcut: "Ctrl+O", onSelect: onOpen },
          ]}
        />
      )}
    </header>
  );
}
