import { Option } from "./exportSettings";

interface Props<T> {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  /** 不能選這個選項的原因；可以選時是 null */
  issue?: (value: T) => string | null;
}

/** 匯出設定的一個下拉選單。 */
export function OptionSelect<T extends string | number>({ label, options, value, onChange, issue }: Props<T>) {
  return (
    <select
      className="export-select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(options[e.target.selectedIndex].value)}
    >
      {options.map((o) => {
        const reason = issue?.(o.value) ?? null;
        return (
          <option key={o.value} value={o.value} disabled={reason !== null}>
            {reason === null ? o.label : `${o.label} — ${reason}`}
          </option>
        );
      })}
    </select>
  );
}
