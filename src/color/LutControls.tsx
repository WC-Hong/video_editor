import { useCallback, useState } from "react";
import { Clip } from "../editor/timeline";
import { fileName } from "../library/asset";
import { ContextMenu } from "../ui/ContextMenu";
import { AdjustmentSlider } from "./AdjustmentSlider";
import { ColorAdjustment, MAX_LUT_STRENGTH, NO_COLOR } from "./color";
import { lutChoices, shownLut } from "./lutList";
import { LutActions } from "./useLut";

export interface LutControlsProps {
  /** 選取的影片片段 */
  clip?: Clip;
  lut: LutActions;
  onDrag: (clipId: string, changes: Partial<ColorAdjustment>) => void;
  onRelease: () => void;
}

/** 選擇 LUT、開關「套用」，下方是強度的拉桿。 */
export function LutControls({ clip, lut, onDrag, onRelease }: LutControlsProps) {
  const color = clip?.color ?? NO_COLOR;
  const shown = shownLut(color.lut, lut.recent);
  const choices = lutChoices(color.lut, lut.recent, lut.missing);
  /** 選單的位置；沒有打開時是 null */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  return (
    <div className="lut-controls">
      <div className="lut-row">
        {/* 不用 <select>：選到已經顯示的那一個時它不會有反應，但仍要打開「套用」 */}
        <button
          type="button"
          className="button lut-combobox"
          aria-label="LUT"
          aria-haspopup="menu"
          title={shown?.path}
          disabled={!clip || choices.length === 0}
          // 不拿焦點，按空白鍵時才不會同時觸發按鈕
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const { left, bottom } = e.currentTarget.getBoundingClientRect();
            setMenu({ x: left, y: bottom + 4 });
            lut.checkMissing(choices.map((c) => c.path));
          }}
        >
          <span className="lut-name">{shown ? fileName(shown.path) : "沒有用過的 LUT"}</span>
          <span aria-hidden="true">▾</span>
        </button>
        <button
          type="button"
          className="button"
          disabled={!clip}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => clip && lut.browse(clip.id)}
        >
          瀏覽...
        </button>
      </div>
      <label className="lut-toggle">
        <input
          type="checkbox"
          checked={color.lutEnabled}
          disabled={!clip || !shown}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onChange={(e) => {
            if (clip) lut.setEnabled(clip, e.target.checked);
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
        value={color.lutStrength}
        disabled={!clip || !shown}
        onDrag={(value) => clip && onDrag(clip.id, { lutStrength: value })}
        onRelease={onRelease}
      />
      {menu && clip && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={choices.map(({ path, missing }) => ({
            label: fileName(path),
            title: path,
            disabled: missing,
            onSelect: () => lut.apply(clip.id, { path }),
          }))}
        />
      )}
    </div>
  );
}
