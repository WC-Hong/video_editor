import { useCallback, useState } from "react";
import { Clip } from "../editor/timeline";
import { fileName } from "../library/asset";
import { ContextMenu } from "../ui/ContextMenu";
import { AdjustmentSlider } from "./AdjustmentSlider";
import { ColorAdjustment, MAX_LUT_STRENGTH, NO_COLOR } from "./color";
import { lutChoices } from "./lutList";
import { LutActions } from "./useLut";

/** 解除 LUT 的選項，固定在第一個 */
const NO_LUT_LABEL = "無";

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
          title={color.lut?.path}
          disabled={!clip}
          // 不拿焦點，按空白鍵時才不會同時觸發按鈕
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const { left, bottom } = e.currentTarget.getBoundingClientRect();
            setMenu({ x: left, y: bottom + 4 });
            lut.checkMissing(choices.map((c) => c.path));
          }}
        >
          <span className="lut-name">{color.lut ? fileName(color.lut.path) : NO_LUT_LABEL}</span>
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
        {/* 按一下開啟，再按一下關閉；開啟時是亮的 */}
        <button
          type="button"
          className={`button${color.lutEnabled ? " primary-button" : ""}`}
          aria-pressed={color.lutEnabled}
          disabled={!clip || !color.lut}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => clip && lut.setEnabled(clip, !color.lutEnabled)}
        >
          套用
        </button>
      </div>
      <AdjustmentSlider
        label="強度"
        min={0}
        max={MAX_LUT_STRENGTH}
        value={color.lutStrength}
        disabled={!clip || !color.lut}
        onDrag={(value) => clip && onDrag(clip.id, { lutStrength: value })}
        onRelease={onRelease}
      />
      {menu && clip && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            { label: NO_LUT_LABEL, onSelect: () => lut.remove(clip.id) },
            ...choices.map(({ path, missing }) => ({
              label: fileName(path),
              title: path,
              disabled: missing,
              onSelect: () => lut.apply(clip.id, { path }),
            })),
          ]}
        />
      )}
    </div>
  );
}
