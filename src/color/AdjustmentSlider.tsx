import { ReactNode, useRef } from "react";

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  /** 拉桿的漸層：左、右兩端的顏色 */
  gradient?: [string, string];
  disabled: boolean;
  /** 拖動中，數值每次改變時 */
  onDrag: (value: number) => void;
  /** 放開滑鼠時 */
  onRelease: () => void;
  /** 右邊改用這個輸入框，不只是顯示數值 */
  field?: ReactNode;
}

/** 一條調整的拉桿，右邊顯示目前的數值。 */
export function AdjustmentSlider({ label, value, min, max, gradient, disabled, onDrag, onRelease, field }: Props) {
  const release = useRef(onRelease);
  release.current = onRelease;

  // 在 window 上等放開：滑鼠移出拉桿、或拖動中拉桿變灰時也收得到
  const waitForRelease = (input: HTMLInputElement) => {
    const done = () => {
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      release.current();
      // 拖完就放掉焦點，方向鍵等按鍵才不會改到數值
      input.blur();
    };
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  };

  return (
    // 不用 <label>：點文字時會讓拉桿拿到焦點
    <div className="adjustment">
      <span className="adjustment-label">{label}</span>
      <input
        type="range"
        aria-label={label}
        className="adjustment-slider"
        style={gradient && { backgroundImage: `linear-gradient(to right, ${gradient.join(", ")})` }}
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        tabIndex={-1}
        onPointerDown={(e) => waitForRelease(e.currentTarget)}
        onChange={(e) => onDrag(Number(e.target.value))}
      />
      {field ?? <span className="adjustment-value">{value}</span>}
    </div>
  );
}
