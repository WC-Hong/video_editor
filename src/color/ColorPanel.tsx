import { Clip } from "../editor/timeline";
import { AdjustmentSlider } from "./AdjustmentSlider";
import { COLOR_RANGE, ColorAdjustment, NO_COLOR } from "./color";
import { LutControls, LutControlsProps } from "./LutControls";

export interface ColorPanelProps extends LutControlsProps {
  /** 選取的影片片段；沒有選取，或選到音軌片段時是 undefined */
  clip?: Clip;
  /** 拖動拉桿，還沒放開 */
  onDrag: (clipId: string, changes: Partial<ColorAdjustment>) => void;
  /** 放開拉桿 */
  onRelease: () => void;
  onReset: (clipId: string) => void;
}

/** 由上到下的拉桿；漸層是往左、右拉會變成的顏色 */
const SLIDERS: { key: Exclude<keyof ColorAdjustment, `lut${string}`>; label: string; gradient?: [string, string] }[] = [
  { key: "temperature", label: "色溫", gradient: ["#3f7df0", "#f2c22e"] },
  { key: "tint", label: "色調", gradient: ["#3fbf4f", "#d944c8"] },
  { key: "saturation", label: "飽和度", gradient: ["#808080", "#f03c3c"] },
  { key: "exposure", label: "曝光" },
  { key: "contrast", label: "對比度" },
];

/** 色彩調整：素材庫的子群組，設定選取的片段的顏色。 */
export function ColorPanel({ onReset, ...lut }: ColorPanelProps) {
  const { clip, onDrag, onRelease } = lut;
  const color = clip?.color ?? NO_COLOR;
  return (
    <div className="color-panel">
      {!clip && <p className="color-hint">請先選取影片軌道上的片段</p>}
      <LutControls {...lut} />
      {SLIDERS.map(({ key, label, gradient }) => (
        <AdjustmentSlider
          key={key}
          label={label}
          gradient={gradient}
          min={-COLOR_RANGE}
          max={COLOR_RANGE}
          value={color[key]}
          disabled={!clip}
          onDrag={(value) => clip && onDrag(clip.id, { [key]: value })}
          onRelease={onRelease}
        />
      ))}
      <button
        type="button"
        className="button color-reset"
        disabled={!clip}
        // 不拿焦點，按空白鍵時才不會同時觸發按鈕
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => clip && onReset(clip.id)}
      >
        重設
      </button>
    </div>
  );
}
