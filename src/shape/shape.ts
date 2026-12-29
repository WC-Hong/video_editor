/**
 * 片段在畫面上的位置和形狀（純邏輯）。實際的畫面由 Rust 的 shape.rs 計算，兩邊的規則要一致。
 * 位置和大小以 1920×1080 的畫面為準，原點是畫面的中心，X 往右為正、Y 往下為正。
 */

export const FRAME = { width: 1920, height: 1080 };

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** 水平的矩形，x、y 是中心 */
export interface Box extends Point, Size {}

/** 裁切後保留的矩形：左上角和大小，以素材的寬高為 1 */
export interface Crop extends Point, Size {}

export type Rotation = 0 | 90 | 180 | 270;

/** 鏡像、旋轉、縮放和位置。先鏡像再旋轉。 */
export interface Transform extends Point {
  /** 相對於「完整的素材等比例放進畫面」的倍率 */
  scale: number;
  mirrorX: boolean;
  mirrorY: boolean;
  /** 順時針幾度 */
  rotation: Rotation;
}

export const MIN_SCALE = 0.05;

export const NO_TRANSFORM: Transform = { x: 0, y: 0, scale: 1, mirrorX: false, mirrorY: false, rotation: 0 };
export const FULL_CROP: Crop = { x: 0, y: 0, width: 1, height: 1 };

/** 片段的外觀中和位置有關的部分；省略代表預設值 */
export interface Shaped {
  transform?: Transform;
  crop?: Crop;
}

function sameValues<T extends object>(a: T, b: T): boolean {
  return (Object.keys(b) as (keyof T)[]).every((key) => a[key] === b[key]);
}

/** 和預設值相同時回傳 undefined：片段省略它就代表預設值。 */
export const normalizeTransform = (t: Transform) => (sameValues(t, NO_TRANSFORM) ? undefined : t);
export const normalizeCrop = (c: Crop) => (sameValues(c, FULL_CROP) ? undefined : c);

/** 把片段本身的方向轉成畫面上看到的方向 */
export function toScreenDirection({ x, y }: Point, { mirrorX, mirrorY, rotation }: Transform): Point {
  if (mirrorX) x = -x;
  if (mirrorY) y = -y;
  if (rotation === 90) return { x: -y, y: x };
  if (rotation === 180) return { x: -x, y: -y };
  if (rotation === 270) return { x: y, y: -x };
  return { x, y };
}

/** toScreenDirection 的相反 */
export function toClipDirection({ x, y }: Point, { mirrorX, mirrorY, rotation }: Transform): Point {
  if (rotation === 90) [x, y] = [y, -x];
  else if (rotation === 180) [x, y] = [-x, -y];
  else if (rotation === 270) [x, y] = [-y, x];
  return { x: mirrorX ? -x : x, y: mirrorY ? -y : y };
}

const isSideways = ({ rotation }: Transform) => rotation % 180 === 90;

/** 縮放 100% 時，裁切後的畫面大小 */
export function clipSize(source: Size, crop: Crop = FULL_CROP): Size {
  const fit = Math.min(FRAME.width / Math.max(1, source.width), FRAME.height / Math.max(1, source.height));
  return {
    width: Math.max(1, source.width) * crop.width * fit,
    height: Math.max(1, source.height) * crop.height * fit,
  };
}

/** 片段在畫面上的範圍 */
export function clipBox({ transform = NO_TRANSFORM, crop }: Shaped, source: Size): Box {
  const { width, height } = clipSize(source, crop);
  const { x, y, scale } = transform;
  return isSideways(transform)
    ? { x, y, width: height * scale, height: width * scale }
    : { x, y, width: width * scale, height: height * scale };
}

/** 畫面上的位置，換算成遮罩使用的座標：片段本身的方向、縮放 100%，原點是裁切後畫面的中心。 */
export function toClipPoint(point: Point, transform: Transform = NO_TRANSFORM): Point {
  const { x, y } = toClipDirection({ x: point.x - transform.x, y: point.y - transform.y }, transform);
  return { x: x / transform.scale, y: y / transform.scale };
}

/** toClipPoint 的相反 */
export function toScreenPoint(point: Point, transform: Transform = NO_TRANSFORM): Point {
  const { x, y } = toScreenDirection(point, transform);
  return { x: x * transform.scale + transform.x, y: y * transform.scale + transform.y };
}

/** 水平鏡像或垂直鏡像，依當下看到的方向。 */
export function mirror(transform: Transform, axis: "x" | "y"): Transform {
  // 轉了 90 度時，看到的左右是片段本身的上下
  return (axis === "x") === isSideways(transform)
    ? { ...transform, mirrorY: !transform.mirrorY }
    : { ...transform, mirrorX: !transform.mirrorX };
}

/** 右旋 90 度，中心和縮放倍率不變。 */
export function rotateRight(transform: Transform): Transform {
  return { ...transform, rotation: ((transform.rotation + 90) % 360) as Rotation };
}

/** 沒有裁切時，完整的畫面會在哪裡 */
export function uncropped({ transform = NO_TRANSFORM, crop = FULL_CROP }: Shaped, source: Size): Transform {
  const { x, y } = toScreenPoint(cropCenter(crop, source), transform);
  // 完整畫面的中心往反方向移動
  return { ...transform, x: 2 * transform.x - x, y: 2 * transform.y - y };
}

/** 保留的矩形的中心，離完整畫面的中心多遠（縮放 100%） */
function cropCenter(crop: Crop, source: Size): Point {
  const { width, height } = clipSize(source);
  return { x: (crop.x + crop.width / 2 - 0.5) * width, y: (crop.y + crop.height / 2 - 0.5) * height };
}

/** 換成新的裁切範圍，留下的部分停在原位、大小不變。 */
export function recrop(shaped: Shaped, crop: Crop, source: Size): Shaped {
  const full = uncropped(shaped, source);
  const { x, y } = toScreenPoint(cropCenter(crop, source), full);
  return { crop: normalizeCrop(crop), transform: normalizeTransform({ ...full, x, y }) };
}

/** 保留的矩形在完整畫面上看到的位置：左上角和大小，以看到的寬高為 1 */
export function toSeenCrop(crop: Crop, transform: Transform): Crop {
  return mapCrop(crop, (p) => toScreenDirection(p, transform));
}

/** toSeenCrop 的相反 */
export function fromSeenCrop(crop: Crop, transform: Transform): Crop {
  return mapCrop(crop, (p) => toClipDirection(p, transform));
}

function mapCrop({ x, y, width, height }: Crop, map: (p: Point) => Point): Crop {
  const a = map({ x: x - 0.5, y: y - 0.5 });
  const b = map({ x: x + width - 0.5, y: y + height - 0.5 });
  // 去掉浮點誤差，沒有裁切時才會剛好等於 FULL_CROP
  const round = (v: number) => Math.round(v * 1e9) / 1e9;
  const [left, top] = [round(Math.min(a.x, b.x) + 0.5), round(Math.min(a.y, b.y) + 0.5)];
  const [right, bottom] = [round(Math.max(a.x, b.x) + 0.5), round(Math.max(a.y, b.y) + 0.5)];
  return { x: left, y: top, width: round(right - left), height: round(bottom - top) };
}

/** 裁切後寬和高最少保留多少 */
const MIN_CROP = 0.02;

/** 拖動哪個頂點或哪一邊：-1 是左（上），1 是右（下），0 是這個方向的中間 */
export interface Side {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** 拖動裁切框的一邊或頂點，side 都是 0 時移動整個框。delta 以看到的寬高為 1。比例自由，不會超出畫面。 */
export function dragCrop(crop: Crop, grip: Side, delta: Point): Crop {
  const drag = (start: number, size: number, side: Side["x"], delta: number): [number, number] => {
    const end = start + size;
    if (side === -1) {
      const moved = Math.min(Math.max(0, start + delta), end - MIN_CROP);
      return [moved, end - moved];
    }
    if (side === 1) return [start, Math.min(Math.max(start + MIN_CROP, end + delta), 1) - start];
    return grip.x === 0 && grip.y === 0 ? [Math.min(Math.max(0, start + delta), 1 - size), size] : [start, size];
  };
  const [x, width] = drag(crop.x, crop.width, grip.x, delta.x);
  const [y, height] = drag(crop.y, crop.height, grip.y, delta.y);
  return { x, y, width, height };
}
