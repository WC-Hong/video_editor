import { ReactNode } from "react";
import { Clip, Timeline, changeMask, setMaskShape } from "../editor/timeline";
import { Drafting } from "../editor/useDraft";
import { MASK_SHAPES, MaskShape, createMask, maskPath } from "../shape/mask";
import { Size } from "../shape/shape";
import { MaskSettings } from "./MaskSettings";

export interface MaskPanelProps {
  /** 選取的影片片段；沒有選取，或選到音軌片段時是 undefined */
  clip?: Clip;
  /** 片段的素材的寬高 */
  source?: Size;
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  draft: Drafting;
}

/** 遮罩：素材庫的子群組，選擇選取的片段的遮罩和設定它的數值。 */
export function MaskPanel({ clip, source, onEdit, draft }: MaskPanelProps) {
  const choice = (shape: MaskShape | null, label: string, children: ReactNode) => (
    <button
      key={label}
      type="button"
      className="mask-choice"
      aria-label={label}
      title={label}
      aria-pressed={clip !== undefined && (clip.mask?.shape ?? null) === shape}
      disabled={!clip || !source}
      // 不拿焦點，按空白鍵時才不會同時觸發按鈕
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => clip && source && onEdit((t) => setMaskShape(t, clip.id, shape, source))}
    >
      {children}
    </button>
  );
  return (
    <div className="mask-panel">
      {!clip && <p className="color-hint">請先選取影片軌道上的片段</p>}
      <div className="mask-choices" role="group" aria-label="形狀">
        {choice(null, "無", "無")}
        {MASK_SHAPES.map(({ shape, label }) =>
          choice(
            shape,
            label,
            <svg width="40" height="40" viewBox="-20 -20 40 40" aria-hidden="true">
              <path fill="currentColor" d={maskPath(createMask(shape, ICON_FRAME))} />
            </svg>,
          ),
        )}
      </div>
      {clip?.mask && (
        <MaskSettings
          // 換片段時重新開始，輸入到一半的數值才不會跑到別的片段
          key={clip.id}
          mask={clip.mask}
          onDrag={(changes) => draft.drag((t) => changeMask(t, clip.id, changes))}
          onRelease={draft.release}
          onChange={(changes) => onEdit((t) => changeMask(t, clip.id, changes))}
        />
      )}
    </div>
  );
}

/** 圖示裡的形狀是短邊的一半，也就是 32 */
const ICON_FRAME = { width: 64, height: 64 };
