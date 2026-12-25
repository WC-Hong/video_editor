import { useEffect, useRef, useState } from "react";
import { Asset } from "../library/asset";
import {
  RULER_HEIGHT,
  TIMELINE_TAIL_SECONDS,
  TRACK_HEADER_WIDTH,
  formatRulerTime,
  rulerStep,
} from "./layout";
import { Clip, Timeline, addTrack, deleteGap, timelineDuration, trackGaps } from "./timeline";

interface Props {
  timeline: Timeline;
  assets: Map<string, Asset>;
  playhead: number;
  onPlayheadChange: (time: number) => void;
  pxPerSecond: number;
  /** 修改編輯區資料 */
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  /** 在片段上按下滑鼠左鍵，可能開始拖動片段 */
  onClipPointerDown: (clip: Clip, e: React.PointerEvent<HTMLDivElement>) => void;
}

export function Editor({ timeline, assets, playhead, onPlayheadChange, pxPerSecond, onEdit, onClipPointerDown }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const viewportWidth = useElementWidth(scrollRef);

  // 時間軸長度：最後一個片段的結尾再多留一段，至少填滿可見範圍
  const visibleSeconds = Math.max(0, viewportWidth - TRACK_HEADER_WIDTH) / pxPerSecond;
  const contentSeconds = Math.max(timelineDuration(timeline) + TIMELINE_TAIL_SECONDS, visibleSeconds, playhead);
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

  const step = rulerStep(pxPerSecond);
  const ticks: number[] = [];
  for (let i = 0; i * step <= contentSeconds; i++) ticks.push(i * step);

  const playheadX = playhead * pxPerSecond;

  return (
    <div className="editor-body">
      <div ref={scrollRef} className="timeline-scroll">
        <div className="timeline-content" style={{ width: TRACK_HEADER_WIDTH + contentWidth }}>
          <div className="ruler-row" style={{ height: RULER_HEIGHT }}>
            <div className="track-corner" style={{ width: TRACK_HEADER_WIDTH }}>
              <button
                type="button"
                className="button"
                title="新增軌道"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEdit(addTrack)}
              >
                ＋
              </button>
            </div>
            <div className="ruler" data-ruler="" style={{ width: contentWidth }} onPointerDown={scrubRuler}>
              {ticks.map((t) => (
                <div key={t} className="ruler-tick" style={{ left: t * pxPerSecond }}>
                  <span>{formatRulerTime(t, step)}</span>
                </div>
              ))}
              <div className="playhead-handle" style={{ left: playheadX }} />
            </div>
          </div>

          {timeline.tracks.map((track, index) => (
            <div key={track.id} className="track-row">
              <div className="track-header" style={{ width: TRACK_HEADER_WIDTH }}>
                V{timeline.tracks.length - index}
              </div>
              <div className="lane" data-track-id={track.id} style={{ width: contentWidth }}>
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
                {track.clips.map((clip) => (
                  <ClipView
                    key={clip.id}
                    clip={clip}
                    asset={assets.get(clip.assetId)}
                    pxPerSecond={pxPerSecond}
                    onPointerDown={(e) => onClipPointerDown(clip, e)}
                  />
                ))}
              </div>
            </div>
          ))}

          <div className="playhead-line" style={{ left: TRACK_HEADER_WIDTH + playheadX }} />
        </div>
      </div>
    </div>
  );
}

interface ClipViewProps {
  clip: Clip;
  asset?: Asset;
  pxPerSecond: number;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
}

function ClipView({ clip, asset, pxPerSecond, onPointerDown }: ClipViewProps) {
  return (
    <div
      className="clip"
      onPointerDown={onPointerDown}
      style={{ left: clip.start * pxPerSecond, width: clip.duration * pxPerSecond }}
      title={asset?.name}
    >
      <span className="clip-label">{asset?.name}</span>
    </div>
  );
}

/** 追蹤元素的寬度 */
function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    setWidth(el.clientWidth);
    return () => observer.disconnect();
  }, [ref]);
  return width;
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
