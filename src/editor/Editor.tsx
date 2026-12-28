import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Asset } from "../library/asset";
import {
  MAX_PX_PER_SECOND,
  MIN_PX_PER_SECOND,
  RULER_HEIGHT,
  TIMELINE_TAIL_SECONDS,
  TRACK_HEADER_WIDTH,
  formatRulerTime,
  rulerStep,
  trackHeight,
} from "./layout";
import { filmstripTime } from "./filmstripTimes";
import { EditToolbar, EditToolbarProps } from "./EditToolbar";
import { ContextMenu } from "../ui/ContextMenu";
import {
  Clip,
  Target,
  Timeline,
  canDetachAudio,
  canSplit,
  clearSelection,
  copySelection,
  cutSelection,
  deleteGap,
  deleteSelection,
  detachAudio,
  paste,
  selectClip,
  selectedClip,
  split,
  timelineDuration,
  trackGaps,
  trackLabel,
} from "./timeline";
import { FILMSTRIP_HEIGHT, useFilmstrip } from "./useFilmstrip";
import { useWaveform } from "./useWaveform";
import { playheadZoomOffset, scrollForZoom, scrollToPlayhead, zoomBy } from "./view";
import { waveformColumns } from "./waveform";

/** 滾輪捲動多少算縮放一格 */
const WHEEL_DELTA_PER_STEP = 100;
/** 一個片段最多畫幾格幀圖，超過時把每格拉寬 */
const MAX_FILMSTRIP_FRAMES = 200;
/** 波形每格的寬度（像素），以及一個片段最多畫幾格；超過時把每格拉寬 */
const WAVEFORM_COLUMN_WIDTH = 2;
const MAX_WAVEFORM_COLUMNS = 4000;
/** 波形的最大音量，也是波形圖一半的高度 */
const MAX_PEAK = 255;

/** 軌道下方的空白處太矮時，至少多留這麼高，要捲動才看得到 */
const MIN_BLANK_HEIGHT = 32;
/** 空白處看得到的高度至少要這麼多，才不用多留 */
const USABLE_BLANK_HEIGHT = 6;

/** 右鍵選單：在哪個位置按的右鍵，以及是不是按在片段上 */
interface MenuState {
  x: number;
  y: number;
  target: Target;
  onClip: boolean;
}

/** 讓 App 的快捷鍵操作編輯區的畫面 */
export interface EditorHandle {
  /** 以時間游標為中心縮放，正數放大、負數縮小 */
  zoomAtPlayhead: (steps: number) => void;
}

interface Props {
  ref?: React.Ref<EditorHandle>;
  toolbar: EditToolbarProps;
  timeline: Timeline;
  assets: Map<string, Asset>;
  playhead: number;
  onPlayheadChange: (time: number) => void;
  playing: boolean;
  /** 按了幾次快轉/倒轉；改變時讓時間游標保持可見 */
  skipCount: number;
  pxPerSecond: number;
  /** 縮放時間軸 */
  onZoom: (pxPerSecond: number) => void;
  /** 修改編輯區資料 */
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  /** 在片段上按下滑鼠左鍵，可能開始拖動片段 */
  onClipPointerDown: (clip: Clip, e: React.PointerEvent<HTMLDivElement>) => void;
}

export function Editor({
  ref,
  toolbar,
  timeline,
  assets,
  playhead,
  onPlayheadChange,
  playing,
  skipCount,
  pxPerSecond,
  onZoom,
  onEdit,
  onClipPointerDown,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { width: viewportWidth, height: viewportHeight } = useElementSize(scrollRef);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  // 程式指定的捲動位置，以及那時可見範圍的右邊緣（秒）：時間軸至少要有這麼長，才捲得到那裡
  const [view, setView] = useState({ scrollLeft: 0, endSeconds: 0 });
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = view.scrollLeft;
  }, [view]);

  const viewWidth = Math.max(0, viewportWidth - TRACK_HEADER_WIDTH);
  const scrollTo = (scrollLeft: number, pxPerSecond: number) =>
    setView({ scrollLeft, endSeconds: (scrollLeft + viewWidth) / pxPerSecond });

  /** 縮放 steps 格，讓 time 出現在可見範圍裡 offsetX 的位置 */
  const zoomAt = (steps: number, time: number, offsetX: number) => {
    const next = zoomBy(pxPerSecond, steps);
    // 已經到上下限時仍要捲動：看不到的時間游標要移到可見範圍
    scrollTo(scrollForZoom(time, offsetX, next), next);
    onZoom(next);
  };

  const scrollLeft = () => scrollRef.current?.scrollLeft ?? 0;

  useImperativeHandle(ref, () => ({
    zoomAtPlayhead: (steps) =>
      zoomAt(steps, playhead, playheadZoomOffset(playhead * pxPerSecond, scrollLeft(), viewWidth)),
  }));

  // 播放中，或按了快轉/倒轉時，時間游標跑出可見範圍就捲動並置中。
  // 播放剛停止的那一次也要檢查：停在結尾時，時間游標和停止播放是同時更新的。
  // 可見範圍變窄時（例如離開全螢幕），原本看得到的時間游標也要保持可見。
  const lastFollowed = useRef({ playing, skipCount, viewWidth });
  useLayoutEffect(() => {
    const last = lastFollowed.current;
    lastFollowed.current = { playing, skipCount, viewWidth };
    if (viewWidth === 0) return;
    const playheadX = playhead * pxPerSecond;
    const hiddenByResize =
      viewWidth < last.viewWidth && scrollToPlayhead(playheadX, scrollLeft(), last.viewWidth) === null;
    if (!playing && !last.playing && skipCount === last.skipCount && !hiddenByResize) return;
    const target = scrollToPlayhead(playheadX, scrollLeft(), viewWidth);
    if (target !== null) scrollTo(target, pxPerSecond);
  }, [playhead, playing, skipCount, pxPerSecond, viewWidth]);

  // Ctrl+滾輪縮放時間軸，滑鼠底下的時間點保持不動。
  // React 的 onWheel 是 passive，沒辦法阻止 WebView 自己縮放頁面，所以直接監聽。
  const zoomAtMouse = useRef((_steps: number, _clientX: number) => {});
  zoomAtMouse.current = (steps, clientX) => {
    const left = scrollRef.current?.getBoundingClientRect().left ?? 0;
    const offsetX = Math.max(0, clientX - left - TRACK_HEADER_WIDTH);
    zoomAt(steps, (scrollLeft() + offsetX) / pxPerSecond, offsetX);
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomAtMouse.current(-e.deltaY / WHEEL_DELTA_PER_STEP, e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  /** 從選單縮放：按右鍵的時間點在畫面上的位置不變 */
  const zoomAtMenu = (steps: number, time: number) => zoomAt(steps, time, time * pxPerSecond - scrollLeft());

  // 時間軸長度：最後一個片段的結尾再多留一段，至少填滿可見範圍
  const contentSeconds = Math.max(
    timelineDuration(timeline) + TIMELINE_TAIL_SECONDS,
    viewWidth / pxPerSecond,
    playhead,
    view.endSeconds,
  );
  const contentWidth = contentSeconds * pxPerSecond;

  // 點擊或拖動時間尺來移動時間游標
  const scrubRuler = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const ruler = e.currentTarget;
    const seek = (clientX: number) => {
      const left = ruler.getBoundingClientRect().left;
      onPlayheadChange(Math.min(Math.max(0, (clientX - left) / pxPerSecond), contentSeconds));
    };
    seek(e.clientX);
    ruler.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => seek(ev.clientX);
    const up = () => {
      ruler.removeEventListener("pointermove", move);
      ruler.removeEventListener("pointerup", up);
      ruler.removeEventListener("pointercancel", up);
    };
    ruler.addEventListener("pointermove", move);
    ruler.addEventListener("pointerup", up);
    ruler.addEventListener("pointercancel", up);
  };

  // 點擊編輯區的空白處或時間尺時取消選取
  const clearSelectionOnEmptyClick = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    if (e.button === 0 && !target.closest(".clip, button")) onEdit(clearSelection);
  };

  // 在片段上按右鍵：先選中它，再顯示完整選單；在空白處按右鍵：只有和片段無關的項目可以按
  const openMenu = (e: React.MouseEvent<HTMLDivElement>, toTarget: (time: number) => Target) => {
    e.preventDefault();
    const time = Math.max(0, (e.clientX - e.currentTarget.getBoundingClientRect().left) / pxPerSecond);
    const clipId = (e.target as HTMLElement).closest<HTMLElement>(".clip")?.dataset.clipId;
    if (clipId) onEdit((t) => selectClip(t, clipId));
    setMenu({ x: e.clientX, y: e.clientY, target: toTarget(time), onClip: clipId !== undefined });
  };

  const tracksHeight = timeline.tracks.reduce((sum, track) => sum + trackHeight(track.type), 0);
  const blankHeight = viewportHeight - RULER_HEIGHT - tracksHeight;
  const blankMinHeight = blankHeight < USABLE_BLANK_HEIGHT ? MIN_BLANK_HEIGHT : 0;

  const selection = selectedClip(timeline);
  const selectionHasAudio = (selection && assets.get(selection.clip.assetId)?.hasAudio) ?? false;

  const step = rulerStep(pxPerSecond);
  const ticks: number[] = [];
  for (let i = 0; i * step <= contentSeconds; i++) ticks.push(i * step);

  const playheadX = playhead * pxPerSecond;

  return (
    <div className="editor-body">
      <EditToolbar {...toolbar} />
      <div ref={scrollRef} className="timeline-scroll" onPointerDown={clearSelectionOnEmptyClick}>
        <div className="timeline-content" style={{ width: TRACK_HEADER_WIDTH + contentWidth }}>
          <div className="ruler-row" style={{ height: RULER_HEIGHT }}>
            <div className="track-corner" style={{ width: TRACK_HEADER_WIDTH }} />
            <div className="ruler" data-ruler="" style={{ width: contentWidth }} onPointerDown={scrubRuler}>
              {ticks.map((t) => (
                <div key={t} className="ruler-tick" style={{ left: t * pxPerSecond }}>
                  <span>{formatRulerTime(t, step)}</span>
                </div>
              ))}
              <div className="playhead-handle" style={{ left: playheadX }} />
            </div>
          </div>

          {timeline.tracks.map((track) => (
            <div key={track.id} className="track-row" style={{ height: trackHeight(track.type) }}>
              <div className="track-header" style={{ width: TRACK_HEADER_WIDTH }}>
                {trackLabel(timeline, track)}
              </div>
              <div
                className="lane"
                data-track-id={track.id}
                style={{ width: contentWidth }}
                onContextMenu={(e) => openMenu(e, (time) => ({ kind: "track", trackId: track.id, time }))}
              >
                {trackGaps(track).map((gap) => (
                  <div
                    key={gap.start}
                    className="gap"
                    style={{ left: gap.start * pxPerSecond, width: (gap.end - gap.start) * pxPerSecond }}
                  >
                    <button
                      type="button"
                      className="gap-trash"
                      title="刪除空白"
                      tabIndex={-1}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onEdit((t) => deleteGap(t, track.id, gap.start))}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                ))}
                {track.clips.map((clip) => {
                  const View = clip.type === "audio" ? AudioClipView : VideoClipView;
                  return (
                    <View
                      key={clip.id}
                      clip={clip}
                      asset={assets.get(clip.assetId)}
                      pxPerSecond={pxPerSecond}
                      selected={clip.id === timeline.selectedClipId}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        onEdit((t) => selectClip(t, clip.id));
                        onClipPointerDown(clip, e);
                      }}
                    />
                  );
                })}
              </div>
            </div>
          ))}

          <div
            className="below-tracks"
            data-below-tracks=""
            style={{ marginLeft: TRACK_HEADER_WIDTH, width: contentWidth, minHeight: blankMinHeight }}
            onContextMenu={(e) => openMenu(e, (time) => ({ kind: "belowBottom", time }))}
          />

          <div className="playhead-line" style={{ left: TRACK_HEADER_WIDTH + playheadX }} />
        </div>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            { label: "剪下", shortcut: "Ctrl+X", disabled: !menu.onClip, onSelect: () => onEdit(cutSelection) },
            { label: "複製", shortcut: "Ctrl+C", disabled: !menu.onClip, onSelect: () => onEdit(copySelection) },
            {
              label: "貼上",
              shortcut: "Ctrl+V",
              // 貼在按右鍵的位置，時間游標不動
              onSelect: () => onEdit((t) => paste(t, menu.target)),
            },
            {
              label: "分割",
              shortcut: "Ctrl+B",
              // 切在時間游標的位置，不是按右鍵的位置
              disabled: !menu.onClip || !canSplit(timeline, playhead),
              onSelect: () => onEdit((t) => split(t, playhead)),
            },
            { label: "刪除", shortcut: "Del", disabled: !menu.onClip, onSelect: () => onEdit(deleteSelection) },
            {
              label: "分離聲音",
              disabled: !menu.onClip || !canDetachAudio(timeline, selectionHasAudio),
              onSelect: () => onEdit((t) => detachAudio(t, selectionHasAudio)),
            },
            {
              label: "放大",
              shortcut: "Ctrl++",
              disabled: pxPerSecond >= MAX_PX_PER_SECOND,
              onSelect: () => zoomAtMenu(1, menu.target.time),
            },
            {
              label: "縮小",
              shortcut: "Ctrl+-",
              disabled: pxPerSecond <= MIN_PX_PER_SECOND,
              onSelect: () => zoomAtMenu(-1, menu.target.time),
            },
          ]}
        />
      )}
    </div>
  );
}

interface ClipViewProps {
  clip: Clip;
  asset?: Asset;
  pxPerSecond: number;
  selected: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
}

/** 片段在軌道上的長方形 */
function ClipBox({
  clip,
  asset,
  pxPerSecond,
  selected,
  onPointerDown,
  children,
}: ClipViewProps & { children?: React.ReactNode }) {
  return (
    <div
      className={`clip clip-${clip.type}${selected ? " selected" : ""}`}
      data-clip-id={clip.id}
      onPointerDown={onPointerDown}
      style={{ left: clip.start * pxPerSecond, width: clip.duration * pxPerSecond }}
      title={asset?.name}
    >
      {children}
      <span className="clip-label">{asset?.name}</span>
    </div>
  );
}

/** 音軌片段：波形算好之前是純色長方形 */
function AudioClipView(props: ClipViewProps) {
  const { clip, asset, pxPerSecond } = props;
  const { sourceStart, duration } = clip;
  const peaks = useWaveform(asset);
  const count = Math.max(
    1,
    Math.min(MAX_WAVEFORM_COLUMNS, Math.ceil((duration * pxPerSecond) / WAVEFORM_COLUMN_WIDTH)),
  );
  // 從中線往上下畫，每格一條直線；無聲的地方也留一條細線
  const path = useMemo(() => {
    if (!peaks) return null;
    const columns = waveformColumns(peaks, { sourceStart, duration }, count);
    return columns
      .map((peak, i) => {
        const half = Math.max(peak, MAX_PEAK / 50);
        return `M${i} ${MAX_PEAK - half}h1v${half * 2}h-1z`;
      })
      .join("");
  }, [peaks, sourceStart, duration, count]);

  return (
    <ClipBox {...props}>
      {path && (
        <svg className="waveform" viewBox={`0 0 ${count} ${MAX_PEAK * 2}`} preserveAspectRatio="none" aria-hidden="true">
          <path d={path} />
        </svg>
      )}
    </ClipBox>
  );
}

function VideoClipView(props: ClipViewProps) {
  const { clip, asset, pxPerSecond } = props;
  const width = clip.duration * pxPerSecond;
  // 每格幀圖的寬度依素材比例；格數依片段的實際寬度決定，補滿整個長方形
  const aspect = asset && asset.height > 0 ? asset.width / asset.height : 16 / 9;
  const count = Math.max(1, Math.min(MAX_FILMSTRIP_FRAMES, Math.ceil(width / (FILMSTRIP_HEIGHT * aspect))));
  const frameWidth = width / count;
  const times: number[] = [];
  // 每格顯示它開始那一刻的畫面
  for (let i = 0; i < count; i++) {
    const t = clip.sourceStart + (i * frameWidth) / pxPerSecond;
    times.push(filmstripTime(t, clip));
  }
  const frames = useFilmstrip(asset, times);

  return (
    <ClipBox {...props}>
      <div className="filmstrip">
        {frames.map((src, i) => (
          <img key={i} src={src} alt="" draggable={false} style={{ width: frameWidth }} />
        ))}
      </div>
    </ClipBox>
  );
}

/** 追蹤元素內容區的大小（不含捲軸） */
function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    update();
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M6 1h4l1 1h3v2H2V2h3l1-1zM3 5h10l-1 10H4L3 5zm3 2v6h1V7H6zm3 0v6h1V7H9z"
      />
    </svg>
  );
}
