import { useEffect, useRef, useState } from "react";

interface Props {
  label: string;
  value: number;
  disabled?: boolean;
  /** 按 Enter 或離開輸入框時 */
  onCommit: (value: number) => void;
}

/** 顯示的數值最多一位小數 */
const format = (value: number) => String(Math.round(value * 10) / 10);

/** 輸入數值，按 Enter 或離開時才套用；無效時恢復原本的數值，按 Esc 放棄。 */
export function NumberField({ label, value, disabled, onCommit }: Props) {
  const [text, setText] = useState<string | null>(null);
  /** 還沒套用的內容。記住開始輸入時的 onCommit，選取別的片段時仍套用在原本的片段 */
  const pending = useRef<{ text: string; commit: (value: number) => void } | null>(null);

  const apply = () => {
    const entered = pending.current;
    pending.current = null;
    setText(null);
    const number = entered && entered.text.trim() !== "" ? Number(entered.text) : NaN;
    if (entered && Number.isFinite(number)) entered.commit(number);
  };
  const latest = useRef(apply);
  latest.current = apply;
  // 輸入到一半時點了別的片段，輸入框直接消失，也算離開
  useEffect(() => () => latest.current(), []);

  return (
    <input
      type="text"
      inputMode="decimal"
      className="text-input number-input"
      aria-label={label}
      disabled={disabled}
      value={text ?? format(value)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        setText(e.target.value);
        pending.current = { text: e.target.value, commit: pending.current?.commit ?? onCommit };
      }}
      onBlur={apply}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          pending.current = null;
          setText(null);
        }
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
    />
  );
}
