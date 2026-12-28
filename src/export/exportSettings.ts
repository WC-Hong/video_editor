/** 匯出設定的選項、位元率和本機紀錄（純邏輯）。 */

export interface Option<T> {
  value: T;
  label: string;
}

export type VideoCodec = "h264" | "hevc" | "av1" | "rle";
export type Container = "mp4" | "mov";
export type AudioCodec = "aac" | "mp3" | "wav" | "flac";

export type Resolution = "480p" | "720p" | "1080p" | "2k" | "4k";
export type Quality = "low" | "medium" | "high";
export type Fps = 24 | 25 | 30 | 50 | 60;

export interface ExportSettings {
  resolution: Resolution;
  quality: Quality;
  fps: Fps;
  videoCodec: VideoCodec;
  container: Container;
  audioCodec: AudioCodec;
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

/** bitRate 是位元率的倍率，無損的是 null；containers 是能裝這種影片的輸出格式，沒有時都可以 */
export const VIDEO_CODECS: (Option<VideoCodec> & {
  description: string;
  bitRate: number | null;
  containers?: Container[];
})[] = [
  { value: "h264", label: "H.264", description: "相容性最好，幾乎到處都能播", bitRate: 1 },
  {
    value: "hevc",
    label: "HEVC",
    description: "同畫質下檔案比 H.264 小約 30～50%，適合 4K，但部分裝置不能直接播",
    bitRate: 0.6,
  },
  {
    value: "av1",
    label: "AV1",
    description: "檔案通常最小且設計上免授權費，但需要較新的裝置才能順暢播放",
    bitRate: 0.5,
    containers: ["mp4"],
  },
  {
    value: "rle",
    label: "RLE",
    description: "無損且支援透明背景，適合去背動畫和字卡，但檔案很大",
    bitRate: null,
    containers: ["mov"],
  },
];

/** value 就是副檔名 */
export const CONTAINERS: Option<Container>[] = [
  { value: "mp4", label: "mp4" },
  { value: "mov", label: "mov" },
];

/** containers 是能裝這種聲音的輸出格式；沒有時都可以 */
export const AUDIO_CODECS: (Option<AudioCodec> & { containers?: Container[] })[] = [
  { value: "aac", label: "aac（192 kbps）" },
  { value: "mp3", label: "mp3（192 kbps）" },
  { value: "wav", label: "wav（16-bit，無損）" },
  { value: "flac", label: "flac（16-bit，無損）", containers: ["mp4"] },
];

export const DEFAULT_SETTINGS: ExportSettings = {
  resolution: "1080p",
  quality: "medium",
  fps: 30,
  videoCodec: "h264",
  container: "mp4",
  audioCodec: "aac",
};

/** 目前選擇的選項 */
export function optionOf<T, O extends Option<T>>(options: O[], value: T): O {
  return options.find((o) => o.value === value) ?? options[0];
}

export function resolutionSize(resolution: Resolution): Size {
  const { width, height } = optionOf(RESOLUTIONS, resolution);
  return { width, height };
}

/** 影片的位元率（bit/s），無損時是 null。H.264 的 1080p、30 fps、中品質是 8 Mbps；fps 加倍時大約是 1.5 倍。 */
export function videoBitRate({ resolution, quality, fps, videoCodec }: ExportSettings): number | null {
  const codecFactor = optionOf(VIDEO_CODECS, videoCodec).bitRate;
  if (codecFactor === null) return null;
  const { width, height } = resolutionSize(resolution);
  const size = (width * height) / (1920 * 1080);
  const factor = optionOf(QUALITIES, quality).bitRate * codecFactor;
  return Math.round(8_000_000 * size * (fps / 30) ** 0.585 * factor);
}

/** 不能選影片品質的原因；可以選時是 null。 */
export function qualityIssue({ videoCodec }: ExportSettings): string | null {
  const { label, bitRate } = optionOf(VIDEO_CODECS, videoCodec);
  return bitRate === null ? `${label} 是無損的，不用選擇品質` : null;
}

/** 不能選這個輸出格式的原因；可以選時是 null。 */
export function containerIssue(container: Container, { videoCodec }: ExportSettings): string | null {
  const { label, containers } = optionOf(VIDEO_CODECS, videoCodec);
  const issue = supportIssue(containers, container);
  return issue && `${label} ${issue}`;
}

/** 不能選這個聲音格式的原因；可以選時是 null。 */
export function audioCodecIssue(codec: AudioCodec, { container }: ExportSettings): string | null {
  return supportIssue(optionOf(AUDIO_CODECS, codec).containers, container);
}

function supportIssue(containers: Container[] | undefined, container: Container): string | null {
  return !containers || containers.includes(container) ? null : `只能用 ${containers.join("、")}`;
}

/** 改變設定，其他項目變成不相容時換成相容的：輸出格式配合影片編碼，聲音格式再配合輸出格式。 */
export function changeSettings(settings: ExportSettings, changes: Partial<ExportSettings>): ExportSettings {
  const next = { ...settings, ...changes };
  const { containers } = optionOf(VIDEO_CODECS, next.videoCodec);
  if (containers && !containers.includes(next.container)) next.container = containers[0];
  if (audioCodecIssue(next.audioCodec, next) !== null) next.audioCodec = "aac";
  return next;
}

export function serializeSettings(settings: ExportSettings): string {
  return JSON.stringify(settings);
}

/** 讀取本機紀錄；沒有紀錄或無效的項目使用預設值，不相容的組合換成相容的。 */
export function parseSettings(text: string | null): ExportSettings {
  const saved = parseObject(text);
  const read = <K extends keyof ExportSettings>(key: K, options: Option<ExportSettings[K]>[]): ExportSettings[K] =>
    options.find((o) => o.value === saved[key])?.value ?? DEFAULT_SETTINGS[key];
  const settings: ExportSettings = {
    resolution: read("resolution", RESOLUTIONS),
    quality: read("quality", QUALITIES),
    fps: read("fps", FPS_OPTIONS),
    videoCodec: read("videoCodec", VIDEO_CODECS),
    container: read("container", CONTAINERS),
    audioCodec: read("audioCodec", AUDIO_CODECS),
  };
  return changeSettings(settings, {});
}

function parseObject(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
