import { useCallback, useRef, useState } from "react";
import { Clip, Timeline, Track, setReversed } from "../editor/timeline";
import { errorMessage } from "../errorMessage";
import { Asset } from "../library/asset";
import { ProgressDialog } from "../ui/ProgressDialog";
import { cancelReverse, findReverse, prepareReverse } from "./reverseClient";
import { ReverseRange, rangeOf, rangesNeeded, sameRange } from "./reverseRange";

interface Options {
  assets: ReadonlyMap<string, Asset>;
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  /** 開始倒放之前 */
  onStart: () => void;
  onError: (message: string) => void;
}

/** 倒放片段，以及產生預覽要用的倒放檔。dialog 是目前要顯示的進度窗口。 */
export function useReverse(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const [percent, setPercent] = useState<number | null>(null);
  /** 開啟專案時取消或失敗，所以還沒有的倒放檔。這些片段預覽時是黑屏 */
  const [absent, setAbsent] = useState<ReverseRange[]>([]);
  /** 開啟專案後才產生好倒放檔的次數，改變時預覽要重新顯示 */
  const [restoreCount, setRestoreCount] = useState(0);
  const busy = useRef(false);
  const cancelled = useRef(false);
  const cancel = () => {
    // 剛好在兩個檔案之間時，Rust 沒有東西可以取消，所以這裡也要記住
    cancelled.current = true;
    void cancelReverse();
  };

  /** 依序產生倒放檔，顯示進度。回傳沒有完成的；取消時，剩下的都不處理。 */
  const prepare = useCallback(async (ranges: ReverseRange[]) => {
    const total = ranges.reduce((sum, r) => sum + r.end - r.start, 0);
    const unfinished: ReverseRange[] = [];
    const errors = new Set<string>();
    let done = 0;
    cancelled.current = false;
    setPercent(0);
    try {
      for (const range of ranges) {
        const length = range.end - range.start;
        const rest = () => ranges.slice(ranges.indexOf(range));
        if (cancelled.current) return { unfinished: [...unfinished, ...rest()], errors };
        try {
          const report = (progress: number) => setPercent(Math.floor(((done + progress * length) / total) * 100));
          if ((await prepareReverse(range, report)) === "cancelled") {
            return { unfinished: [...unfinished, ...rest()], errors };
          }
        } catch (e) {
          errors.add(errorMessage(e));
          unfinished.push(range);
        }

        done += length;
      }
      return { unfinished, errors };
    } finally {
      setPercent(null);
    }
  }, []);

  /** 同一時間只處理一個 */
  const run = useCallback(async (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await action();
    } catch (e) {
      latest.current.onError(`倒放失敗：${errorMessage(e)}`);
    } finally {
      busy.current = false;
    }
  }, []);

  const isAbsent = (clip: Clip) => {
    const range = rangeOf(clip, options.assets);
    return range !== null && absent.some((r) => sameRange(r, range));
  };

  /** 倒放或恢復正常。沒有倒放檔的片段則重新產生。 */
  const toggle = (clip: Clip) => {
    const { assets, onEdit, onStart, onError } = latest.current;
    if (clip.reversed && !isAbsent(clip)) return onEdit((t) => setReversed(t, clip.id, false));
    onStart();
    if (clip.type === "audio") return onEdit((t) => setReversed(t, clip.id, true));
    const range = rangeOf(clip, assets);
    if (!range) return;
    void run(async () => {
      const found = await findReverse(range);
      if (!found) {
        const { unfinished, errors } = await prepare([range]);
        if (errors.size > 0) onError(`倒放失敗：${[...errors].join("\n")}`);
        if (unfinished.length > 0) return;
      }
      setAbsent((all) => all.filter((r) => !sameRange(r, range)));
      if (clip.reversed) setRestoreCount((n) => n + 1);
      else onEdit((t) => setReversed(t, clip.id, true, found ?? { start: range.start, end: range.end }));
    });
  };

  /** 開啟專案後，重新產生已經不在的倒放檔。 */
  const restore = useCallback(
    (tracks: Track[], assets: Asset[]) => {
      setAbsent([]);
      void run(async () => {
        const needed = rangesNeeded(tracks, new Map(assets.map((a) => [a.id, a])));
        const found = await Promise.all(needed.map(findReverse));
        const missing = needed.filter((_, i) => !found[i]);
        if (missing.length === 0) return;
        const { unfinished, errors } = await prepare(missing);
        setAbsent(unfinished);
        setRestoreCount((n) => n + 1);
        if (errors.size > 0) latest.current.onError(`有些片段無法倒放：\n${[...errors].join("\n")}`);
      });
    },
    [prepare, run],
  );

  return {
    toggle,
    restore,
    restoreCount,
    /** 正在倒放，按下按鈕會恢復正常 */
    isActive: (clip: Clip) => clip.reversed === true && !isAbsent(clip),
    /** 正在產生倒放檔，不能做其他操作 */
    running: percent !== null,
    dialog: percent !== null && <ProgressDialog title="倒放中" percent={percent} onCancel={cancel} />,
  };
}
