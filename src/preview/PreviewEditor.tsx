import { ReactNode, useRef, useState } from "react";
import { Drafting } from "../editor/useDraft";
import {
  Clip,
  Timeline,
  changeMask,
  clearSelection,
  isInside,
  selectClip,
  selectedClip,
  transformClip,
} from "../editor/timeline";
import { Guide, RotatedBox, moveBox, resizeBox, rotateTo } from "../shape/handles";
import { MIN_MASK_SIZE, Mask, cornerRadius, isRatioLocked, maskPath, rotate } from "../shape/mask";
import {
  FRAME,
  MIN_SCALE,
  NO_TRANSFORM,
  Point,
  Size,
  clipBox,
  clipSize,
  toClipPoint,
  toScreenPoint,
  Side,
} from "../shape/shape";
import { startPointerDrag } from "../ui/pointerDrag";
import { SourceSize, clipAtPoint } from "./pick";
import { PreviewView } from "./usePreviewArea";

/** 多近才會吸住（螢幕上的像素） */
const SNAP_PX = 8;
/** 旋轉的圓點離遮罩上緣多遠（螢幕上的像素） */
const ROTATE_HANDLE_PX = 28;
/** 圓角是 0 時，圓角的圓點離右上角多遠（螢幕上的像素） */
const ROUNDNESS_HANDLE_PX = 18;

const CORNERS: Side[] = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];
const EDGES: Side[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

export interface PreviewEditorProps {
  /** 包含拖動中還沒寫入的改變 */
  timeline: Timeline;
  playhead: number;
  sizeOf: SourceSize;
  /** 編輯遮罩，不是片段 */
  maskMode: boolean;
  onEdit: (update: (timeline: Timeline) => Timeline) => void;
  draft: Drafting;
}

/**
 * 疊在影片上面：點擊選取片段，拖動外框和控制點來編輯片段或它的遮罩。
 * children 是裁切框，有的時候取代外框和控制點。
 */
export function PreviewEditor({
  timeline,
  playhead,
  sizeOf,
  maskMode,
  onEdit,
  draft,
  view,
  playing,
  children,
}: PreviewEditorProps & { view: PreviewView; playing: boolean; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  /** 對齊線的兩端（畫面的座標） */
  const [guides, setGuides] = useState<[Point, Point][]>([]);
  const { unit } = view;

  const toFrame = (e: { clientX: number; clientY: number }): Point => {
    const { left, top } = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - left - view.center.x) / unit, y: (e.clientY - top - view.center.y) / unit };
  };

  const selected = selectedClip(timeline)?.clip;
  const source = selected && sizeOf(selected.assetId);
  // 播放中，或時間游標不在選取的片段內時不顯示
  const clip = !playing && selected?.type === "video" && isInside(selected, playhead) ? selected : undefined;
  const mask = maskMode ? clip?.mask : undefined;

  /**
   * 開始拖動。from 是拖動的點原本的位置，move 收到它要移到的地方。
   * 滑鼠按下的位置和 from 的距離維持不變，點在圓點的邊緣時才不會跳一下。
   */
  const drag = (e: React.PointerEvent, from: Point, move: (to: Point, snapPx: number) => [Point, Point][]) => {
    e.stopPropagation();
    // 不拿焦點：正在輸入的數值框仍要離開
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const start = toFrame(e);
    startPointerDrag(e, {
      onMove: (ev) => {
        const now = toFrame(ev);
        const to = { x: from.x + now.x - start.x, y: from.y + now.y - start.y };
        setGuides(move(to, ev.ctrlKey ? 0 : SNAP_PX));
      },
      onEnd: () => {
        setGuides([]);
        draft.release();
      },
    });
  };

  const dragClip = (e: React.PointerEvent, clip: Clip, source: Size, side?: Side) => {
    const box = { ...clipBox(clip, source), rotation: 0 };
    const transform = clip.transform ?? NO_TRANSFORM;
    const from = side ? { x: box.x + (side.x * box.width) / 2, y: box.y + (side.y * box.height) / 2 } : box;
    const min = MIN_SCALE / transform.scale;
    drag(e, from, (to, snapPx) => {
      const snapping = { frame: FRAME, distance: snapPx / unit };
      const { box: next, guides } = side
        ? resizeBox(box, side, to, { width: box.width * min, height: box.height * min }, snapping)
        : moveBox(box, { x: to.x - from.x, y: to.y - from.y }, snapping);
      const scale = side ? Math.max(MIN_SCALE, (transform.scale * next.width) / box.width) : transform.scale;
      draft.drag((t) => transformClip(t, clip.id, (current) => ({ ...current, x: next.x, y: next.y, scale })));
      return guides.map((guide) => guideLine(guide, FRAME));
    });
  };

  /** 拖動遮罩：在片段本身的座標裡計算，片段旋轉或鏡像時才會跟著滑鼠 */
  const dragMask = (
    e: React.PointerEvent,
    { id, transform = NO_TRANSFORM, crop }: Clip,
    source: Size,
    from: Point,
    change: (to: Point, snapDistance: number, frame: Size) => { mask: Partial<RotatedBox & Mask>; guides?: Guide[] },
  ) => {
    const frame = clipSize(source, crop);
    drag(e, toScreenPoint(from, transform), (to, snapPx) => {
      const { mask, guides = [] } = change(toClipPoint(to, transform), snapPx / unit / transform.scale, frame);
      draft.drag((t) => changeMask(t, id, mask));
      return guides.map((guide) => {
        const [a, b] = guideLine(guide, frame);
        return [toScreenPoint(a, transform), toScreenPoint(b, transform)];
      });
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const point = toFrame(e);
    // 影片外面的部分看不到，不算點到片段
    const visible = Math.abs(point.x) <= FRAME.width / 2 && Math.abs(point.y) <= FRAME.height / 2;
    const picked = visible ? clipAtPoint(timeline, playhead, point, sizeOf) : undefined;
    onEdit((t) => (picked ? selectClip(t, picked.id) : clearSelection(t)));
    const size = picked && sizeOf(picked.assetId);
    if (!picked || !size || playing) return;
    if (!maskMode || !picked.mask) return dragClip(e, picked, size);
    const { mask } = picked;
    dragMask(e, picked, size, mask, (to, distance, frame) => {
      const { box, guides } = moveBox(mask, { x: to.x - mask.x, y: to.y - mask.y }, { frame, distance });
      return { mask: { x: box.x, y: box.y }, guides };
    });
  };

  const px = (p: Point) => ({ x: p.x * unit + view.center.x, y: p.y * unit + view.center.y });

  const clipOutline = (clip: Clip, source: Size) => {
    const box = clipBox(clip, source);
    const { x, y } = px({ x: box.x - box.width / 2, y: box.y - box.height / 2 });
    return (
      <>
        <rect className="outline" x={x} y={y} width={box.width * unit} height={box.height * unit} />
        {CORNERS.map((side) => {
          const at = px({ x: box.x + (side.x * box.width) / 2, y: box.y + (side.y * box.height) / 2 });
          return (
            <Handle
              key={`${side.x},${side.y}`}
              at={intoView(at, view)}
              cursor={cursorFor(side)}
              onPointerDown={(e) => dragClip(e, clip, source, side)}
            />
          );
        })}
      </>
    );
  };

  const maskOutline = (clip: Clip, mask: Mask, source: Size) => {
    const transform = clip.transform ?? NO_TRANSFORM;
    const scale = unit * transform.scale;
    /** 遮罩裡的位置（沒有旋轉時離中心多遠）→ 片段的座標 */
    const inClip = (p: Point) => {
      const { x, y } = rotate(p, mask.rotation);
      return { x: mask.x + x, y: mask.y + y };
    };
    const toPx = (p: Point) => px(toScreenPoint(p, transform));
    const cornerPath = CORNERS.map((side) => {
      const { x, y } = toPx(inClip({ x: (side.x * mask.width) / 2, y: (side.y * mask.height) / 2 }));
      return `${x} ${y}`;
    });

    const top = inClip({ x: 0, y: -mask.height / 2 });
    const rotateAt = inClip({ x: 0, y: -mask.height / 2 - ROTATE_HANDLE_PX / scale });
    const [topPx, rotatePx] = [toPx(top), toPx(rotateAt)];

    const { a, b, c, d, e, f } = maskMatrix(mask, transform, px);
    const sides = isRatioLocked(mask.shape) ? CORNERS : [...CORNERS, ...EDGES];

    // 圓角的圓點沿著對角線移動：圓角是 0 時離頂點一小段，最大時在短邊的一半
    const inset = ROUNDNESS_HANDLE_PX / scale;
    const reach = Math.max(1, Math.min(mask.width, mask.height) / 2 - inset);
    const offset = inset + (cornerRadius(mask) / Math.max(1, Math.min(mask.width, mask.height) / 2)) * reach;
    const roundAt = inClip({ x: mask.width / 2 - offset, y: -mask.height / 2 + offset });

    return (
      <>
        <path className="outline" d={`M${cornerPath.join("L")}Z`} />
        <path className="outline mask-shape" d={maskPath(mask)} transform={`matrix(${a} ${b} ${c} ${d} ${e} ${f})`} />
        <line className="outline" x1={topPx.x} y1={topPx.y} x2={rotatePx.x} y2={rotatePx.y} />
        {sides.map((side) => {
          const at = inClip({ x: (side.x * mask.width) / 2, y: (side.y * mask.height) / 2 });
          const min = { width: MIN_MASK_SIZE, height: MIN_MASK_SIZE };
          const [center, atPx] = [toPx(mask), toPx(at)];
          return (
            <Handle
              key={`${side.x},${side.y}`}
              at={intoView(atPx, view)}
              cursor={cursorFor({ x: Math.sign(rough(atPx.x - center.x)), y: Math.sign(rough(atPx.y - center.y)) })}
              onPointerDown={(e) =>
                dragMask(e, clip, source, at, (to, distance, frame) => {
                  // 等比例縮放時，短邊也不能小於最小的大小
                  const { box, guides } = resizeBox(mask, side, to, min, { frame, distance });
                  const { x, y, width, height } = box;
                  return { mask: { x, y, width, height }, guides };
                })
              }
            />
          );
        })}
        <Handle
          at={intoView(rotatePx, view)}
          cursor="grab"
          label="旋轉"
          onPointerDown={(e) =>
            dragMask(e, clip, source, rotateAt, (to, distance) => ({
              mask: { rotation: rotateTo(mask, to, distance) },
            }))
          }
        >
          <path d="M3.6 -2.4A4.4 4.4 0 1 0 4.4 0.6M4.4 -4.6V-1.8H1.6" />
        </Handle>
        {mask.shape === "rectangle" && (
          <Handle
            at={toPx(roundAt)}
            cursor="pointer"
            label="圓角"
            onPointerDown={(e) =>
              dragMask(e, clip, source, roundAt, (to) => {
                const local = rotate({ x: to.x - mask.x, y: to.y - mask.y }, -mask.rotation);
                const moved = (mask.width / 2 - local.x + (local.y + mask.height / 2)) / 2;
                return { mask: { roundness: Math.round(((moved - inset) / reach) * 100) } };
              })
            }
          >
            <path d="M-4 -3.4H-0.6A4 4 0 0 1 3.4 0.6V4" />
          </Handle>
        )}
      </>
    );
  };

  return (
    <div ref={ref} className="preview-editor" onPointerDown={onPointerDown}>
      {children}
      <svg>
        {guides.map(([a, b], i) => {
          const [from, to] = [px(a), px(b)];
          return <line key={i} className="guide" x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
        })}
        {!children && clip && source && (mask ? maskOutline(clip, mask, source) : clipOutline(clip, source))}
      </svg>
    </div>
  );
}

/** 對齊線橫跨整個 frame */
function guideLine({ axis, at }: Guide, frame: Size): [Point, Point] {
  const [x, y] = [frame.width / 2, frame.height / 2];
  return axis === "x" ? [{ x: at, y: -y }, { x: at, y }] : [{ x: -x, y: at }, { x, y: at }];
}

/** 遮罩自己的座標 → 螢幕，SVG 的 matrix */
function maskMatrix(mask: Mask, transform: typeof NO_TRANSFORM, px: (p: Point) => Point) {
  const at = (p: Point) => {
    const { x, y } = rotate(p, mask.rotation);
    return px(toScreenPoint({ x: mask.x + x, y: mask.y + y }, transform));
  };
  const [origin, right, down] = [at({ x: 0, y: 0 }), at({ x: 1, y: 0 }), at({ x: 0, y: 1 })];
  return {
    a: right.x - origin.x,
    b: right.y - origin.y,
    c: down.x - origin.x,
    d: down.y - origin.y,
    e: origin.x,
    f: origin.y,
  };
}

/** 差不到半個像素時當作同一個位置 */
const rough = (distance: number) => (Math.abs(distance) < 0.5 ? 0 : distance);

function cursorFor({ x, y }: { x: number; y: number }): string {
  if (x === 0) return "ns-resize";
  if (y === 0) return "ew-resize";
  return x === y ? "nwse-resize" : "nesw-resize";
}

/** 片段比預覽區大時，把圓點留在看得到的邊緣，才拖得到。 */
export function intoView(at: Point, { size }: PreviewView): Point {
  const clamp = (v: number, max: number) => Math.min(Math.max(HANDLE_RADIUS, v), max - HANDLE_RADIUS);
  return { x: clamp(at.x, size.width), y: clamp(at.y, size.height) };
}

const HANDLE_RADIUS = 6;
/** 有圖示的圓點比較大 */
const ICON_HANDLE_RADIUS = 9;

interface HandleProps {
  at: Point;
  cursor: string;
  label?: string;
  onPointerDown: (e: React.PointerEvent) => void;
  /** 圖示 */
  children?: ReactNode;
}

/** 可以拖動的圓點 */
export function Handle({ at, cursor, label, onPointerDown, children }: HandleProps) {
  return (
    <g
      className="handle"
      style={{ cursor }}
      transform={`translate(${at.x} ${at.y})`}
      onPointerDown={(e) => {
        if (e.button === 0) onPointerDown(e);
        else e.stopPropagation();
      }}
    >
      {label && <title>{label}</title>}
      {/* 比看到的大一點，比較好按 */}
      <circle className="handle-target" r={ICON_HANDLE_RADIUS + 3} />
      <circle r={children ? ICON_HANDLE_RADIUS : HANDLE_RADIUS} />
      {children}
    </g>
  );
}
