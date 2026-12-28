import { Option } from "./exportSettings";

interface Props<T> {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** 匯出設定的一個下拉選單。 */
export function OptionSelect<T extends string | number>({ label, options, value, onChange }: Props<T>) {
  return (
    <select
      className="export-select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(options[e.target.selectedIndex].value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
