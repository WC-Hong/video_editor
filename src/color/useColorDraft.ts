import { useCallback, useMemo, useRef, useState } from "react";
import { Timeline, adjustColor } from "../editor/timeline";
import { ColorAdjustment } from "./color";

/** 拖動中、還沒寫進編輯區的調整 */
interface Draft {
  clipId: string;
  changes: Partial<ColorAdjustment>;
}

/** 拖動拉桿時只改變顯示和預覽用的 timeline，放開時才用 onEdit 寫入，整次拖動才會是一步復原。 */
export function useColorDraft(timeline: Timeline, onEdit: (update: (timeline: Timeline) => Timeline) => void) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const latest = useRef<Draft | null>(null);

  const update = useCallback((draft: Draft | null) => {
    latest.current = draft;
    setDraft(draft);
  }, []);
  const drag = useCallback(
    (clipId: string, changes: Partial<ColorAdjustment>) => update({ clipId, changes }),
    [update],
  );
  const release = useCallback(() => {
    const draft = latest.current;
    if (!draft) return;
    update(null);
    onEdit((t) => adjustColor(t, draft.clipId, draft.changes));
  }, [update, onEdit]);

  const drafted = useMemo(
    () => (draft ? adjustColor(timeline, draft.clipId, draft.changes) : timeline),
    [timeline, draft],
  );
  return { drafted, drag, release };
}
