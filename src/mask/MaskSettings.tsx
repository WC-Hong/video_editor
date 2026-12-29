import { AdjustmentSlider } from "../color/AdjustmentSlider";
import { MASK_EDGE_MAX, Mask } from "../shape/mask";
import { NumberDragger } from "../ui/NumberDragger";
import { NumberField } from "../ui/NumberField";

type Changes = Partial<Omit<Mask, "shape">>;
type Key = keyof Changes;

interface Props {
  mask: Mask;
  /** 拖動菱形或拉桿，還沒放開 */
  onDrag: (changes: Changes) => void;
  onRelease: () => void;
  /** 輸入數值 */
  onChange: (changes: Changes) => void;
}

/** 用數值設定遮罩。 */
export function MaskSettings({ mask, onDrag, onRelease, onChange }: Props) {
  const number = (key: Key, label: string, short: string) => (
    <div className="mask-number">
      <span className="mask-number-label">{short}</span>
      <NumberField label={label} value={mask[key]} onCommit={(value) => onChange({ [key]: value })} />
      <NumberDragger
        label={label}
        value={mask[key]}
        onDrag={(value) => onDrag({ [key]: value })}
        onRelease={onRelease}
      />
    </div>
  );
  const slider = (key: "feather" | "roundness", label: string) => (
    <AdjustmentSlider
      label={label}
      min={0}
      max={MASK_EDGE_MAX}
      value={mask[key]}
      disabled={false}
      onDrag={(value) => onDrag({ [key]: value })}
      onRelease={onRelease}
      field={<NumberField label={label} value={mask[key]} onCommit={(value) => onChange({ [key]: value })} />}
    />
  );
  return (
    <div className="mask-settings">
      <div className="mask-row" role="group" aria-label="位置">
        <span className="mask-row-label">位置</span>
        {number("x", "X", "X")}
        {number("y", "Y", "Y")}
      </div>
      <div className="mask-row" role="group" aria-label="旋轉">
        <span className="mask-row-label">旋轉</span>
        {number("rotation", "旋轉", "°")}
      </div>
      <div className="mask-row" role="group" aria-label="大小">
        <span className="mask-row-label">大小</span>
        {number("width", "寬", "寬")}
        {number("height", "高", "高")}
      </div>
      {slider("feather", "邊緣模糊")}
      {mask.shape === "rectangle" && slider("roundness", "圓角")}
    </div>
  );
}
