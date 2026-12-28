import { useCallback, useState } from "react";
import { ContextMenu } from "../ui/ContextMenu";

export interface FileButtonProps {
  /** 專案名稱，不含副檔名 */
  name: string;
  /** 已經有專案檔；還沒儲存過時不能開啟檔案位置和重新命名 */
  hasFile: boolean;
  onSave: () => void;
  onOpen: () => void;
  onSaveAs: () => void;
  onReveal: () => void;
  onRename: (name: string) => void;
}

/** 檔案按鈕和它的選單。按鈕顯示專案名稱，重新命名時變成輸入框。 */
export function FileButton({ name, hasFile, onSave, onOpen, onSaveAs, onReveal, onRename }: FileButtonProps) {
  /** 檔案選單的位置；沒有打開時是 null */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [renaming, setRenaming] = useState(false);

  return (
    <>
      {renaming ? (
        <NameInput
          name={name}
          onSubmit={(newName) => {
            setRenaming(false);
            onRename(newName);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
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
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            { label: "儲存", shortcut: "Ctrl+S", onSelect: onSave },
            { label: "開啟", shortcut: "Ctrl+O", onSelect: onOpen },
            { label: "另存新檔", onSelect: onSaveAs },
            { label: "開啟檔案位置", disabled: !hasFile, onSelect: onReveal },
            { label: "重新命名", disabled: !hasFile, onSelect: () => setRenaming(true) },
          ]}
        />
      )}
    </>
  );
}

interface NameInputProps {
  name: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

/** 重新命名的輸入框：Enter 確定，按 Esc 或點其他地方取消。 */
function NameInput({ name, onSubmit, onCancel }: NameInputProps) {
  const [value, setValue] = useState(name);
  return (
    <input
      type="text"
      className="text-input file-name-input"
      aria-label="專案名稱"
      autoFocus
      spellCheck={false}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={onCancel}
      onKeyDown={(e) => {
        // 輸入法正在選字時，Enter 和 Esc 是給輸入法用的
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") onSubmit(value);
        else if (e.key === "Escape") onCancel();
      }}
    />
  );
}
