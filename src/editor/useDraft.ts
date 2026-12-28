import { useCallback, useMemo, useRef, useState } from "react";
import { Timeline } from "./timeline";

type Update = (timeline: Timeline) => Timeline;

export interface Drafting {
  /** 拖動中，update 是從編輯區目前的狀態變成拖動後的樣子 */
  drag: (update: Update) => void;
  /** 放開時 */
  release: () => void;
}

/**
 * 拖動拉桿或控制點時只改變顯示和預覽用的編輯區，放開時才用 onEdit 寫入，整次拖動才會是一步復原。
 */
export function useDraft(timeline: Timeline, onEdit: (update: Update) => void): Drafting & { drafted: Timeline } {
  const [draft, setDraft] = useState<{ update: Update } | null>(null);
  const latest = useRef<Update | null>(null);

  const drag = useCallback((update: Update) => {
    latest.current = update;
    setDraft({ update });
  }, []);
  const release = useCallback(() => {
    const update = latest.current;
    if (!update) return;
    latest.current = null;
    setDraft(null);
    onEdit(update);
  }, [onEdit]);

  const drafted = useMemo(() => (draft ? draft.update(timeline) : timeline), [timeline, draft]);
  return { drafted, drag, release };
}
