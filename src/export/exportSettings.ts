/** 匯出設定的選項、位元率和本機紀錄（純邏輯）。 */

export interface Option<T> {
  value: T;
  label: string;
}

export type Resolution = "480p" | "720p" | "1080p" | "2k" | "4k";
export type Quality = "low" | "medium" | "high";
export type Fps = 24 | 25 | 30 | 50 | 60;

export interface ExportSettings {
  resolution: Resolution;
  quality: Quality;
  fps: Fps;
}

interface Size {
  width: number;
  height: number;
}

export const RESOLUTIONS: (Option<Resolution> & Size)[] = [
  { value: "480p", label: "480p（854×480）", width: 854, height: 480 },
  { value: "720p", label: "720p（1280×720）", width: 1280, height: 720 },
  { value: "1080p", label: "1080p（1920×1080）", width: 1920, height: 1080 },
  { value: "2k", label: "2k（2560×1440）", width: 2560, height: 1440 },
  { value: "4k", label: "4k（3840×2160）", width: 3840, height: 2160 },
];

/** bitRate 是位元率的倍率 */
export const QUALITIES: (Option<Quality> & { bitRate: number })[] = [
  { value: "low", label: "低", bitRate: 0.5 },
  { value: "medium", label: "中", bitRate: 1 },
  { value: "high", label: "高", bitRate: 2 },
];

export const FPS_OPTIONS: Option<Fps>[] = ([24, 25, 30, 50, 60] as const).map((value) => ({
  value,
  label: `${value} fps`,
}));

export const DEFAULT_SETTINGS: ExportSettings = {
  resolution: "1080p",
  quality: "medium",
  fps: 30,
};

/** 目前選擇的選項 */
export function optionOf<T, O extends Option<T>>(options: O[], value: T): O {
  return options.find((o) => o.value === value) ?? options[0];
}

export function resolutionSize(resolution: Resolution): Size {
  const { width, height } = optionOf(RESOLUTIONS, resolution);
  return { width, height };
}

/** 影片的位元率（bit/s）。1080p、30 fps、中品質是 8 Mbps；fps 加倍時大約是 1.5 倍。 */
export function videoBitRate({ resolution, quality, fps }: ExportSettings): number {
  const { width, height } = resolutionSize(resolution);
  const size = (width * height) / (1920 * 1080);
  return Math.round(8_000_000 * size * (fps / 30) ** 0.585 * optionOf(QUALITIES, quality).bitRate);
}

export function serializeSettings(settings: ExportSettings): string {
  return JSON.stringify(settings);
}

/** 讀取本機紀錄；沒有紀錄或無效的項目使用預設值。 */
export function parseSettings(text: string | null): ExportSettings {
  const saved = parseObject(text);
  const read = <K extends keyof ExportSettings>(key: K, options: Option<ExportSettings[K]>[]): ExportSettings[K] =>
    options.find((o) => o.value === saved[key])?.value ?? DEFAULT_SETTINGS[key];
  return {
    resolution: read("resolution", RESOLUTIONS),
    quality: read("quality", QUALITIES),
    fps: read("fps", FPS_OPTIONS),
  };
}

function parseObject(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
