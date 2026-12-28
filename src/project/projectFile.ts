/** 專案檔（vjson）的內容（純邏輯）。讀寫檔案和計算相對位置由 Rust 負責（ADR 0002）。 */
import { COLOR_RANGE, ColorAdjustment, Lut, MAX_LUT_STRENGTH, normalizeColor } from "../color/color";
import { Clip, Track } from "../editor/timeline";
import { Asset, fileName, uniqueFileNames } from "../library/asset";
import { MASK_EDGE_MAX, MASK_SHAPES, MIN_MASK_SIZE, Mask, isRatioLocked } from "../shape/mask";
import { Crop, MIN_SCALE, Transform, normalizeCrop, normalizeTransform } from "../shape/shape";

export const PROJECT_EXTENSION = "vjson";

const FORMAT = "video_editor-project";
/** 儲存時的專案檔格式版本 */
const VERSION = 3;
/** 還能開啟的最舊版本。版本 2 沒有變形、裁切、遮罩、倒放和定鏡，都當作預設值 */
const OLDEST_VERSION = 2;

export interface SavedAsset extends Pick<Asset, "id" | "path" | "duration" | "width" | "height" | "hasAudio"> {
  type: "video";
  /** 以專案檔所在的資料夾為基準；素材在不同磁碟時是 null */
  relativePath: string | null;
}

/** 片段使用的 LUT 的位置，規則和素材相同 */
export interface SavedLut {
  path: string;
  relativePath: string | null;
}

export interface ProjectFile {
  /** 上次匯出的目錄；還沒匯出過時是 null */
  exportDirectory: string | null;
  assets: SavedAsset[];
  tracks: Track<SavedLut>[];
}

/** 開啟專案時，檔案實際的位置（由 Rust 找出來） */
export interface ResolvedLocation {
  /** 相對位置和絕對位置都找不到時是 null */
  found: string | null;
  /** 相對位置指向的地方 */
  relativeTarget: string | null;
}

/** 依序列出每個片段使用的 LUT；沒有選過 LUT 的片段不列出，同一個 LUT 會重複。 */
export function lutsOf<L>(tracks: Track<L>[]): L[] {
  return tracks.flatMap((t) => t.clips.flatMap((c) => c.color?.lut ?? []));
}

/** 依 lutsOf 的順序，修改每個有 LUT 的片段的色彩調整。 */
export function mapLuts<L, M>(
  tracks: Track<L>[],
  update: (color: ColorAdjustment<L>, lut: L, index: number) => ColorAdjustment<M>,
): Track<M>[] {
  let index = 0;
  return tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      const { color, ...rest } = clip;
      if (!color) return rest;
      const { lut } = color;
      return { ...rest, color: lut === null ? { ...color, lut: null } : update(color, lut, index++) };
    }),
  }));
}

/**
 * 換成每個 LUT 實際的位置，locations 依 lutsOf 的順序。
 * 找不到的關閉「套用」，保留其他設定；missing 是它們的檔名，同一個只列一次。
 */
export function locateLuts(
  tracks: Track<SavedLut>[],
  locations: ResolvedLocation[],
): { tracks: Track[]; missing: string[] } {
  const missing: string[] = [];
  const located = mapLuts(tracks, (color, { path }, i): ColorAdjustment => {
    const { found, relativeTarget } = locations[i];
    if (found !== null) return { ...color, lut: { path: found } };
    missing.push(path);
    return { ...color, lut: { path, missing: { relativeTarget } }, lutEnabled: false };
  });
  return { tracks: located, missing: uniqueFileNames(missing) };
}

/** 檔案按鈕上顯示的專案名稱。path 是專案檔的位置，還沒儲存過時是 null。 */
export function projectName(path: string | null): string {
  return path === null ? "New Project" : fileName(path).replace(new RegExp(`\\.${PROJECT_EXTENSION}$`, "i"), "");
}

/** 判斷有沒有未儲存的修改時比較的內容；相對位置由專案檔的位置決定，不算在內。 */
export interface ProjectContent extends Pick<ProjectFile, "exportDirectory"> {
  tracks: Track<Pick<Lut, "path">>[];
  assets: Omit<SavedAsset, "relativePath" | "type">[];
}

export function sameContent(a: ProjectContent, b: ProjectContent): boolean {
  return contentKey(a) === contentKey(b);
}

function contentKey({ exportDirectory, assets, tracks }: ProjectContent): string {
  const assetKeys = assets.map((a) => [a.id, a.path, a.duration, a.width, a.height, a.hasAudio]);
  const trackKeys = tracks.map((t) => [
    t.id,
    t.type,
    t.clips.map((c) => [
      c.id,
      c.type,
      c.assetId,
      c.start,
      c.sourceStart,
      c.duration,
      c.audioDetached ?? false,
      c.color ? colorKey(c.color) : null,
      c.transform ? transformKey(c.transform) : null,
      c.crop ? [c.crop.x, c.crop.y, c.crop.width, c.crop.height] : null,
      c.mask ? maskKey(c.mask) : null,
      c.reversed ?? false,
      c.reversedRange ? [c.reversedRange.start, c.reversedRange.end] : null,
      c.freeze ?? null,
    ]),
  ]);
  return JSON.stringify([exportDirectory, assetKeys, trackKeys]);
}

function colorKey(color: ColorAdjustment<Pick<Lut, "path">>) {
  const { lut, lutEnabled, lutStrength, temperature, tint, saturation, exposure, contrast } = color;
  return [lut?.path ?? null, lutEnabled, lutStrength, temperature, tint, saturation, exposure, contrast];
}

function transformKey({ x, y, scale, mirrorX, mirrorY, rotation }: Transform) {
  return [x, y, scale, mirrorX, mirrorY, rotation];
}

function maskKey({ shape, x, y, rotation, width, height, feather, roundness }: Mask) {
  return [shape, x, y, rotation, width, height, feather, roundness];
}

export function serializeProject({ exportDirectory, assets, tracks }: ProjectFile): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, exportDirectory, assets, tracks }, null, 2);
}

/** 解析專案檔的內容。損壞或版本不支援時丟出 Error，message 可以直接顯示給使用者。 */
export function parseProject(text: string): ProjectFile {
  const project = asObject(parseJson(text));
  check(project.format === FORMAT);
  const version = asNumber(project.version, 1);
  if (version > VERSION) throw new Error("這個專案是用較新版本的程式儲存的，請先更新程式");
  if (version < OLDEST_VERSION) throw new Error("這個專案是用舊版本的程式儲存的，已經不支援");

  const assets = asArray(project.assets).map(parseAsset);
  const tracks = asArray(project.tracks).map(parseTrack);
  checkUnique(assets.map((a) => a.id));
  checkUnique(tracks.flatMap((t) => [t.id, ...t.clips.map((c) => c.id)]));
  const assetIds = new Set(assets.map((a) => a.id));
  check(tracks.every((t) => t.clips.every((c) => assetIds.has(c.assetId))));
  // 至少有一條影片軌道，而且聲音軌道都在影片軌道下方
  check(tracks[0]?.type === "video");
  check(tracks.every((t, i) => i === 0 || t.type === "audio" || tracks[i - 1].type === "video"));
  return { exportDirectory: asNullableString(project.exportDirectory), assets, tracks };
}

function parseAsset(value: unknown): SavedAsset {
  const asset = asObject(value);
  check(asset.type === "video");
  return {
    id: asString(asset.id),
    type: "video",
    path: asString(asset.path),
    relativePath: asNullableString(asset.relativePath),
    duration: asPositive(asset.duration),
    width: asNumber(asset.width, 0),
    height: asNumber(asset.height, 0),
    hasAudio: asBoolean(asset.hasAudio),
  };
}

/** 片段位置容許的誤差（秒），避免浮點誤差被當成損壞 */
const TIME_TOLERANCE = 1e-6;

function parseTrack(value: unknown): Track<SavedLut> {
  const track = asObject(value);
  const { type } = track;
  if (type !== "video" && type !== "audio") throw damaged();
  const clips = asArray(track.clips).map((clip) => parseClip(clip, type));
  check(clips.every((c, i) => i === 0 || clips[i - 1].start + clips[i - 1].duration <= c.start + TIME_TOLERANCE));
  return { id: asString(track.id), type, clips };
}

function parseClip(value: unknown, type: Clip["type"]): Clip<SavedLut> {
  const clip = asObject(value);
  check(clip.type === type);
  const parsed: Clip<SavedLut> = {
    id: asString(clip.id),
    type,
    assetId: asString(clip.assetId),
    start: Math.max(0, asNumber(clip.start, -TIME_TOLERANCE)),
    sourceStart: asNumber(clip.sourceStart, 0),
    duration: asPositive(clip.duration),
  };
  if (clip.audioDetached !== undefined && asBoolean(clip.audioDetached)) parsed.audioDetached = true;
  if (clip.reversed !== undefined && asBoolean(clip.reversed)) parsed.reversed = true;
  // 音軌片段沒有和畫面有關的設定
  const { color, transform, crop, mask, reversedRange, freeze } = clip;
  const look = [color, transform, crop, mask, reversedRange, freeze];
  check(type === "video" || look.every((v) => v === undefined));

  const optional = {
    color: color === undefined ? undefined : normalizeColor(parseColor(color)),
    transform: transform === undefined ? undefined : normalizeTransform(parseTransform(transform)),
    crop: crop === undefined ? undefined : normalizeCrop(parseCrop(crop)),
    mask: mask === undefined ? undefined : parseMask(mask),
    freeze: freeze === undefined ? undefined : asNumber(freeze, 0),
    reversedRange: reversedRange === undefined ? undefined : parseRange(reversedRange, parsed),
  };
  // 倒放的影片片段一定有處理過的範圍；定鏡沒有倒放
  check(type === "audio" || (parsed.reversed ?? false) === (optional.reversedRange !== undefined));
  check(!parsed.reversed || optional.freeze === undefined);
  return Object.assign(parsed, Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined)));
}

function parseTransform(value: unknown): Transform {
  const transform = asObject(value);
  const { rotation } = transform;
  if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270) throw damaged();
  return {
    x: asNumber(transform.x, -Infinity),
    y: asNumber(transform.y, -Infinity),
    scale: asNumber(transform.scale, MIN_SCALE),
    mirrorX: asBoolean(transform.mirrorX),
    mirrorY: asBoolean(transform.mirrorY),
    rotation,
  };
}

/** 裁切範圍容許的浮點誤差 */
const CROP_TOLERANCE = 1e-6;

function parseCrop(value: unknown): Crop {
  const crop = asObject(value);
  const { x, y } = { x: asNumber(crop.x, 0, 1), y: asNumber(crop.y, 0, 1) };
  const { width, height } = { width: asPositive(crop.width), height: asPositive(crop.height) };
  check(x + width <= 1 + CROP_TOLERANCE && y + height <= 1 + CROP_TOLERANCE);
  return { x, y, width, height };
}

function parseMask(value: unknown): Mask {
  const mask = asObject(value);
  const shape = MASK_SHAPES.find((s) => s.shape === mask.shape)?.shape;
  if (!shape) throw damaged();
  const { width, height } = { width: asNumber(mask.width, MIN_MASK_SIZE), height: asNumber(mask.height, MIN_MASK_SIZE) };
  check(!isRatioLocked(shape) || width === height);
  const rotation = asNumber(mask.rotation, 0);
  check(rotation < 360);
  return {
    shape,
    x: asNumber(mask.x, -Infinity),
    y: asNumber(mask.y, -Infinity),
    rotation,
    width,
    height,
    feather: asNumber(mask.feather, 0, MASK_EDGE_MAX),
    roundness: asNumber(mask.roundness, 0, MASK_EDGE_MAX),
  };
}

/** 倒放處理過的範圍，要涵蓋片段使用的那一段 */
function parseRange(value: unknown, clip: Pick<Clip, "sourceStart" | "duration">): Clip["reversedRange"] {
  const range = asObject(value);
  const { start, end } = { start: asNumber(range.start, 0), end: asNumber(range.end, 0) };
  check(start <= clip.sourceStart + TIME_TOLERANCE && clip.sourceStart + clip.duration <= end + TIME_TOLERANCE);
  return { start, end };
}

function parseColor(value: unknown): ColorAdjustment<SavedLut> {
  const color = asObject(value);
  const slider = (value: unknown) => asNumber(value, -COLOR_RANGE, COLOR_RANGE);
  const lut = color.lut === null ? null : asObject(color.lut);
  const lutEnabled = asBoolean(color.lutEnabled);
  check(lut !== null || !lutEnabled);
  return {
    lut: lut && { path: asString(lut.path), relativePath: asNullableString(lut.relativePath) },
    lutEnabled,
    lutStrength: asNumber(color.lutStrength, 0, MAX_LUT_STRENGTH),
    temperature: slider(color.temperature),
    tint: slider(color.tint),
    saturation: slider(color.saturation),
    exposure: slider(color.exposure),
    contrast: slider(color.contrast),
  };
}

const damaged = () => new Error("檔案已損壞，或不是專案檔");

function check(valid: boolean) {
  if (!valid) throw damaged();
}

function checkUnique(ids: string[]) {
  check(new Set(ids).size === ids.length);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw damaged();
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) throw damaged();
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw damaged();
  return value;
}

function asString(value: unknown): string {
  if (typeof value !== "string") throw damaged();
  return value;
}

function asNullableString(value: unknown): string | null {
  return value === null ? null : asString(value);
}

function asBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw damaged();
  return value;
}

function asNumber(value: unknown, min: number, max = Infinity): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw damaged();
  return value;
}

function asPositive(value: unknown): number {
  const number = asNumber(value, 0);
  check(number > 0);
  return number;
}
