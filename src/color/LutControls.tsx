import { useCallback, useEffect, useState } from "react";
import { Clip } from "../editor/timeline";
import { fileName } from "../library/asset";
import { ContextMenu } from "../ui/ContextMenu";
import { AdjustmentSlider } from "./AdjustmentSlider";
import { ColorAdjustment, Lut, MAX_LUT_STRENGTH, NO_COLOR } from "./color";
import { LutPick, canApplyLut, lutChoices, selectedLut } from "./lutList";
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

/** 選好 LUT 後按「套用」才會生效，下方是強度的拉桿。 */
export function LutControls({ clip, lut, onDrag, onRelease }: LutControlsProps) {
  const color = clip?.color ?? NO_COLOR;

  const [picked, setPicked] = useState<LutPick | null>(null);
  // 作廢的要清掉，否則復原或選回原本的片段時又會出現
  useEffect(() => setPicked(null), [clip?.id, clip?.color?.lut]);
  const selected = selectedLut(clip, picked);
  const canApply = clip !== undefined && canApplyLut(color, selected);
  const pick = (clip: Clip, lut: Lut | null) =>
    setPicked({ clipId: clip.id, from: clip.color?.lut ?? null, lut });
  const choices = lutChoices(color.lut, lut.recent, lut.missing);
  /** 選單的位置；沒有打開時是 null */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  return (
    <div className="lut-controls">
      <div className="lut-row">

        <button
          type="button"
          className="button lut-combobox"
          aria-label="LUT"
          aria-haspopup="menu"
          title={selected?.path}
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
          <span className="lut-name">{selected ? fileName(selected.path) : NO_LUT_LABEL}</span>
          <span aria-hidden="true">▾</span>
        </button>
        <button
          type="button"
          className="button"
          disabled={!clip}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={async () => {
            const chosen = clip && (await lut.browse());
            if (chosen) pick(clip, chosen);
          }}
        >
          瀏覽...
        </button>
        {/* 選好的和片段使用的不同時才能按 */}
        <button
          type="button"
          className={`button${canApply ? " primary-button" : ""}`}
          disabled={!canApply}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => clip && lut.apply(clip.id, selected)}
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
            { label: NO_LUT_LABEL, onSelect: () => pick(clip, null) },
            ...choices.map(({ path, missing }) => ({
              label: fileName(path),
              title: path,
              disabled: missing,
              onSelect: () => pick(clip, { path }),
            })),
          ]}
        />
      )}
    </div>
  );
}
