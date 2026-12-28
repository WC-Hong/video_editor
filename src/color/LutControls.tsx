import { Clip } from "../editor/timeline";
import { fileName } from "../library/asset";
import { AdjustmentSlider } from "./AdjustmentSlider";
import { ColorAdjustment, MAX_LUT_STRENGTH, NO_COLOR } from "./color";

export interface LutControlsProps {
  /** 選取的影片片段 */
  clip?: Clip;
  onBrowseLut: (clipId: string) => void;
  onEnableLut: (clip: Clip, enabled: boolean) => void;
  onDrag: (clipId: string, changes: Partial<ColorAdjustment>) => void;
  onRelease: () => void;
}

/** 選擇 LUT、開關「套用」，下方是強度的拉桿。 */
export function LutControls({ clip, onBrowseLut, onEnableLut, onDrag, onRelease }: LutControlsProps) {
  const { lut, lutEnabled, lutStrength } = clip?.color ?? NO_COLOR;
  return (
    <div className="lut-controls">
      <div className="lut-row">
        <span className="lut-name" title={lut?.path}>
          {lut ? fileName(lut.path) : "沒有 LUT"}
        </span>
        <button
          type="button"
          className="button"
          disabled={!clip}
          // 不拿焦點，按空白鍵時才不會同時觸發按鈕
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => clip && onBrowseLut(clip.id)}
        >
          瀏覽...
        </button>
      </div>
      <label className="lut-toggle">
        <input
          type="checkbox"
          checked={lutEnabled}
          disabled={!clip || !lut}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onChange={(e) => {
            if (clip) onEnableLut(clip, e.target.checked);
            // 點文字時也會拿到焦點
            e.target.blur();
          }}
        />
        套用
      </label>
      <AdjustmentSlider
        label="強度"
        min={0}
        max={MAX_LUT_STRENGTH}
        value={lutStrength}
        disabled={!clip || !lut}
        onDrag={(value) => clip && onDrag(clip.id, { lutStrength: value })}
        onRelease={onRelease}
      />
    </div>
  );
}
