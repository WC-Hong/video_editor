/**
 * 遮罩（純邏輯）。數值以片段本身的方向、縮放 100% 為準，原點是裁切後畫面的中心。
 * 形狀要和 Rust 的 gpu.rs、shaders.hlsl 一致。
 */
import { Point, Size } from "./shape";

export type MaskShape = "circle" | "rectangle" | "star" | "heart";

export interface Mask extends Point, Size {
  shape: MaskShape;
  /** 順時針 0～359 度 */
  rotation: number;
  /** 邊緣模糊和圓角：0～MASK_EDGE_MAX，最大是短邊的一半。只有矩形有圓角 */
  feather: number;
  roundness: number;
}

export const MASK_SHAPES: { shape: MaskShape; label: string }[] = [
  { shape: "circle", label: "圓形" },
  { shape: "rectangle", label: "矩形" },
  { shape: "star", label: "星形" },
  { shape: "heart", label: "愛心" },
];

export const MASK_EDGE_MAX = 100;
/** 遮罩最小的寬和高 */
export const MIN_MASK_SIZE = 10;

/** 長寬固定比例的形狀，寬和高永遠相同 */
export const isRatioLocked = (shape: MaskShape) => shape === "star" || shape === "heart";

/** 第一次套用：在片段正中央，長寬都是短邊的一半。 */
export function createMask(shape: MaskShape, clip: Size): Mask {
  const side = Math.max(MIN_MASK_SIZE, Math.min(clip.width, clip.height) / 2);
  return { shape, x: 0, y: 0, rotation: 0, width: side, height: side, feather: 0, roundness: 0 };
}

/** 換形狀，保留其他設定。固定比例的形狀長寬都用較短的邊。 */
export function changeMaskShape(mask: Mask, shape: MaskShape): Mask {
  if (!isRatioLocked(shape)) return { ...mask, shape };
  const side = Math.min(mask.width, mask.height);
  return { ...mask, shape, width: side, height: side };
}

/** 換算成 0～359 的整數度數 */
export const normalizeAngle = (degrees: number) => ((Math.round(degrees) % 360) + 360) % 360;

/** 修改數值，超出範圍的會限制在範圍內；固定比例的形狀改寬或高時，另一個跟著變。 */
export function adjustMask(mask: Mask, changes: Partial<Omit<Mask, "shape">>): Mask {
  const next = { ...mask, ...changes };
  if (isRatioLocked(mask.shape)) {
    const side = changes.width ?? changes.height ?? mask.width;
    next.width = next.height = side;
  }
  const edge = (value: number) => Math.min(Math.max(0, value), MASK_EDGE_MAX);
  return {
    ...next,
    width: Math.max(MIN_MASK_SIZE, next.width),
    height: Math.max(MIN_MASK_SIZE, next.height),
    rotation: normalizeAngle(next.rotation),
    feather: edge(next.feather),
    roundness: edge(next.roundness),
  };
}

/** 順時針旋轉 */
export function rotate({ x, y }: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

/** 五角星內側頂點的半徑，外側是 1 */
const STAR_INNER = 0.45;

/** 五角星的頂點，剛好放進寬高都是 1、中心在原點的正方形 */
const STAR: Point[] = Array.from({ length: 10 }, (_, i) => {
  const radius = i % 2 === 0 ? 1 : STAR_INNER;
  const angle = (i * Math.PI) / 5;
  const width = 2 * Math.cos(Math.PI / 10);
  const height = 1 + Math.cos(Math.PI / 5);
  return { x: (radius * Math.sin(angle)) / width, y: (1 - radius * Math.cos(angle)) / height - 0.5 };
});

/** 愛心是兩個半圓加上 45 度的尖角：半圓的半徑、寬和高 */
const HEART = { radius: Math.SQRT2 / 4, width: 0.5 + Math.SQRT2 / 2, height: 0.75 + Math.SQRT2 / 4 };

/** 圓角的半徑 */
export function cornerRadius({ shape, roundness, width, height }: Mask): number {
  return shape === "rectangle" ? ((roundness / MASK_EDGE_MAX) * Math.min(width, height)) / 2 : 0;
}

/** 形狀的外框，SVG 的 path。中心在原點，沒有旋轉。 */
export function maskPath(mask: Mask): string {
  const { shape, width: w, height: h } = mask;
  if (shape === "circle") {
    return `M${-w / 2} 0A${w / 2} ${h / 2} 0 1 1 ${w / 2} 0A${w / 2} ${h / 2} 0 1 1 ${-w / 2} 0Z`;
  }
  if (shape === "star") return `M${STAR.map((p) => `${p.x * w} ${p.y * h}`).join("L")}Z`;
  if (shape === "heart") {
    const at = (x: number, y: number) => `${(x / HEART.width) * w} ${(0.5 - y / HEART.height) * h}`;
    const arc = `A${(HEART.radius / HEART.width) * w} ${(HEART.radius / HEART.height) * h} 0 0 0`;
    return `M${at(0, 0)}L${at(0.5, 0.5)}${arc} ${at(0, 1)}${arc} ${at(-0.5, 0.5)}Z`;
  }
  const r = cornerRadius(mask);
  const [x, y] = [w / 2, h / 2];
  const corner = `A${r} ${r} 0 0 1`;
  return (
    `M${-x + r} ${-y}H${x - r}${corner} ${x} ${-y + r}V${y - r}${corner} ${x - r} ${y}` +
    `H${-x + r}${corner} ${-x} ${y - r}V${-y + r}${corner} ${-x + r} ${-y}Z`
  );
}

/** 這個位置是不是在形狀裡面 */
export function isInsideMask(mask: Mask, point: Point): boolean {
  const local = rotate({ x: point.x - mask.x, y: point.y - mask.y }, -mask.rotation);
  // 以寬高為 1
  const [x, y] = [local.x / mask.width, local.y / mask.height];
  if (Math.abs(x) > 0.5 || Math.abs(y) > 0.5) return false;
  if (mask.shape === "circle") return Math.hypot(x, y) <= 0.5;
  if (mask.shape === "star") {
    let inside = false;
    STAR.forEach((a, i) => {
      const b = STAR[(i + 9) % 10];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    });
    return inside;
  }
  if (mask.shape === "heart") {
    const [hx, hy] = [Math.abs(x) * HEART.width, (0.5 - y) * HEART.height];
    return hx + hy > 1 ? Math.hypot(hx - 0.25, hy - 0.75) <= HEART.radius : hx <= hy;
  }
  const r = cornerRadius(mask);
  const dx = Math.max(0, Math.abs(local.x) - (mask.width / 2 - r));
  const dy = Math.max(0, Math.abs(local.y) - (mask.height / 2 - r));
  return Math.hypot(dx, dy) <= r;
}
