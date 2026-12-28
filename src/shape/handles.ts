/** 拖動控制點：移動、縮放、旋轉和磁吸（純邏輯）。 */
import { rotate } from "./mask";
import { Box, Point, Size } from "./shape";

/** 可以旋轉的矩形，x、y 是中心 */
export interface RotatedBox extends Box {
  /** 順時針幾度 */
  rotation: number;
}

/** 拖動哪個頂點或哪一邊：-1 是左（上），1 是右（下），0 是這個方向的中間 */
export interface Side {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** 要顯示的對齊線：x 是直線，y 是橫線 */
export interface Guide {
  axis: "x" | "y";
  at: number;
}

export interface Snapping {
  /** 對齊這個大小、中心在原點的矩形 */
  frame: Size;
  /** 多近才會吸住；0 是不吸 */
  distance: number;
}

/** 浮點誤差的容許範圍 */
const EPSILON = 1e-6;

const AXES = ["x", "y"] as const;

const half = (frame: Size, axis: "x" | "y") => (axis === "x" ? frame.width : frame.height) / 2;

/** 中心在原點、旋轉後的矩形，兩個方向各超出中心多少 */
function extent({ width, height, rotation }: Omit<RotatedBox, "x" | "y">): Point {
  const a = rotate({ x: width / 2, y: height / 2 }, rotation);
  const b = rotate({ x: width / 2, y: -height / 2 }, rotation);
  return { x: Math.max(Math.abs(a.x), Math.abs(b.x)), y: Math.max(Math.abs(a.y), Math.abs(b.y)) };
}

/** 中心或邊緣剛好對齊的地方 */
function guidesOf(box: RotatedBox, frame: Size): Guide[] {
  const size = extent(box);
  return AXES.flatMap((axis) => {
    const edge = half(frame, axis);
    const [start, end] = [box[axis] - size[axis], box[axis] + size[axis]];
    const near = (a: number, b: number) => Math.abs(a - b) < EPSILON * 1000;
    return [
      ...(near(box[axis], 0) ? [0] : []),
      ...[-edge, edge].filter((line) => near(start, line) || near(end, line)),
    ].map((at) => ({ axis, at }));
  });
}

export interface Dragged {
  box: RotatedBox;
  guides: Guide[];
}

const finish = (box: RotatedBox, { frame, distance }: Snapping): Dragged => ({
  box,
  guides: distance > 0 ? guidesOf(box, frame) : [],
});

/** 移動。靠近中心或邊緣時吸住，兩個方向分開判斷。 */
export function moveBox(box: RotatedBox, delta: Point, snapping: Snapping): Dragged {
  const size = extent(box);
  const moved = { ...box, x: box.x + delta.x, y: box.y + delta.y };
  for (const axis of AXES) {
    const edge = half(snapping.frame, axis);
    const at = moved[axis];
    const offsets = [-at];
    for (const line of [-edge, edge]) offsets.push(line - (at - size[axis]), line - (at + size[axis]));
    const nearest = offsets.reduce((best, d) => (Math.abs(d) < Math.abs(best) ? d : best));
    if (Math.abs(nearest) <= snapping.distance) moved[axis] += nearest;
  }
  return finish(moved, snapping);
}

/**
 * 拖動頂點或邊，對面的頂點或邊不動。頂點等比例縮放，邊只改變寬或高。
 * pointer 是頂點或邊的中點要移到的地方，minSize 是最小的寬和高。
 */
export function resizeBox(
  box: RotatedBox,
  side: Side,
  pointer: Point,
  minSize: Size,
  snapping: Snapping,
): Dragged {
  // 從不動的頂點（或邊的中點），到拖動的頂點（或邊的中點）
  const span = rotate({ x: side.x * box.width, y: side.y * box.height }, box.rotation);
  const anchor = { x: box.x - span.x / 2, y: box.y - span.y / 2 };
  const at = (t: number): RotatedBox => ({
    ...box,
    x: anchor.x + (span.x * t) / 2,
    y: anchor.y + (span.y * t) / 2,
    width: side.x === 0 ? box.width : box.width * t,
    height: side.y === 0 ? box.height : box.height * t,
  });
  const min = Math.max(
    side.x === 0 ? 0 : minSize.width / box.width,
    side.y === 0 ? 0 : minSize.height / box.height,
  );
  // 滑鼠投影到對角線（或垂直於邊的方向）上，是原本的幾倍
  const along = (pointer.x - anchor.x) * span.x + (pointer.y - anchor.y) * span.y;
  const wanted = Math.max(min, along / (span.x ** 2 + span.y ** 2));

  // 倍率改變時，中心和每個邊緣都是直線移動，可以直接算出對齊時的倍率
  let best = { t: wanted, distance: Infinity };
  const [now, next] = [at(wanted), at(wanted + 1)];
  const [size, nextSize] = [extent(now), extent(next)];
  for (const axis of AXES) {
    const edge = half(snapping.frame, axis);
    const lines: [number, number, number[]][] = [
      [now[axis], next[axis], [0]],
      [now[axis] - size[axis], next[axis] - nextSize[axis], [-edge, edge]],
      [now[axis] + size[axis], next[axis] + nextSize[axis], [-edge, edge]],
    ];
    for (const [position, nextPosition, targets] of lines) {
      const speed = nextPosition - position;
      if (Math.abs(speed) < EPSILON) continue;
      for (const target of targets) {
        const t = wanted + (target - position) / speed;
        const distance = Math.abs(target - position);
        if (t >= min && distance <= snapping.distance && distance < best.distance) best = { t, distance };
      }
    }
  }
  return finish(at(best.t), snapping);
}

/** 旋轉的控制點在矩形的正上方。靠近 0、90、180、270 度時吸住，distance 以控制點移動的距離計算。 */
export function rotateTo(center: Point, pointer: Point, distance: number): number {
  const [x, y] = [pointer.x - center.x, pointer.y - center.y];
  const angle = (Math.atan2(x, -y) * 180) / Math.PI;
  const nearest = Math.round(angle / 90) * 90;
  const moved = ((Math.abs(angle - nearest) * Math.PI) / 180) * Math.hypot(x, y);
  return moved <= distance ? nearest : angle;
}
