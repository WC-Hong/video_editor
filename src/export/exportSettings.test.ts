import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  ExportSettings,
  parseSettings,
  resolutionSize,
  serializeSettings,
  videoBitRate,
} from "./exportSettings";

const settings = (changes: Partial<ExportSettings>): ExportSettings => ({ ...DEFAULT_SETTINGS, ...changes });

describe("匯出設定", () => {
  it("第一次是 1080p、中品質、30 fps", () => {
    expect(parseSettings(null)).toMatchObject({ resolution: "1080p", quality: "medium", fps: 30 });
  });

  it.each([
    ["480p", 854, 480],
    ["720p", 1280, 720],
    ["1080p", 1920, 1080],
    ["2k", 2560, 1440],
    ["4k", 3840, 2160],
  ] as const)("%s 是 %d×%d", (resolution, width, height) => {
    expect(resolutionSize(resolution)).toEqual({ width, height });
  });
});

describe("影片的位元率", () => {
  // 預期值是依票上的公式另外算出來的
  it.each<[string, Partial<ExportSettings>, number]>([
    ["1080p 中 30 fps", {}, 8],
    ["低品質是一半", { quality: "low" }, 4],
    ["高品質是兩倍", { quality: "high" }, 16],
    ["4k 是 1080p 的四倍", { resolution: "4k" }, 32],
    ["480p", { resolution: "480p" }, 1.581],
    ["60 fps 是 30 fps 的 1.5 倍", { fps: 60 }, 12],
    ["24 fps", { fps: 24 }, 7.021],
    ["2k 高 50 fps", { resolution: "2k", quality: "high", fps: 50 }, 38.35],
  ])("%s", (_name, changes, mbps) => {
    expect(videoBitRate(settings(changes)) / 1e6).toBeCloseTo(mbps, 2);
  });

  it("是整數（bit/s）", () => {
    expect(Number.isInteger(videoBitRate(settings({ resolution: "480p", fps: 25 })))).toBe(true);
  });
});

describe("記在本機的匯出設定", () => {
  it("存起來再讀取，內容相同", () => {
    const changed = settings({ resolution: "4k", quality: "low", fps: 24 });
    expect(parseSettings(serializeSettings(changed))).toEqual(changed);
  });

  it.each(["不是 JSON", "null", "[]", "3", '"a"', "{}"])("無效時使用預設值：%s", (text) => {
    expect(parseSettings(text)).toEqual(DEFAULT_SETTINGS);
  });

  it("只有一項無效時，那一項使用預設值", () => {
    const text = JSON.stringify({ resolution: "8k", quality: "high", fps: "60" });
    expect(parseSettings(text)).toEqual(settings({ quality: "high" }));
  });
});
