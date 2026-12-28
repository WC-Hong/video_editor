export interface CropBarProps {
  onDone: () => void;
  onReset: () => void;
  onCancel: () => void;
}

/** 裁切時影片上方的按鈕。 */
export function CropBar({ onDone, onReset, onCancel }: CropBarProps) {
  const buttons = [
    { label: "完成", title: "完成（Enter）", onClick: onDone, primary: true },
    { label: "重設", title: "恢復完整畫面", onClick: onReset },
    { label: "取消", title: "取消（Esc）", onClick: onCancel },
  ];
  return (
    <div className="crop-buttons" role="toolbar" aria-label="裁切" data-crop="">
      {buttons.map(({ label, title, onClick, primary }) => (
        <button
          key={label}
          type="button"
          className={`button${primary ? " primary-button" : ""}`}
          title={title}
          // 不拿焦點，Enter 才不會按到按鈕
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClick}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
