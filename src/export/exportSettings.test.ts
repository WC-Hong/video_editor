import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  ExportSettings,
  audioCodecIssue,
  changeSettings,
  containerIssue,
  qualityIssue,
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
    ["HEVC 是 H.264 的 0.6 倍", { videoCodec: "hevc" }, 4.8],
    ["AV1 是 H.264 的一半", { videoCodec: "av1" }, 4],
    ["4k 高 HEVC", { videoCodec: "hevc", resolution: "4k", quality: "high" }, 38.4],
  ])("%s", (_name, changes, mbps) => {
    expect((videoBitRate(settings(changes)) ?? 0) / 1e6).toBeCloseTo(mbps, 2);
  });

  it("RLE 是無損的，沒有位元率", () => {
    expect(videoBitRate(settings({ videoCodec: "rle", container: "mov" }))).toBeNull();
  });

  it("是整數（bit/s）", () => {
    expect(Number.isInteger(videoBitRate(settings({ resolution: "480p", fps: 25 })))).toBe(true);
  });
});

describe("相容的組合", () => {
  it("預設是 H.264、mp4 和 aac", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ videoCodec: "h264", container: "mp4", audioCodec: "aac" });
  });

  it("RLE 只能用 mov，mp4 註明原因", () => {
    expect(containerIssue("mov", settings({ videoCodec: "rle" }))).toBeNull();
    expect(containerIssue("mp4", settings({ videoCodec: "rle" }))).toBe("RLE 只能用 mov");
  });

  it("選 RLE 時自動切換成 mov，flac 也改成 aac", () => {
    expect(changeSettings(settings({ audioCodec: "flac" }), { videoCodec: "rle" })).toEqual(
      settings({ videoCodec: "rle", container: "mov", audioCodec: "aac" }),
    );
    expect(changeSettings(settings({ audioCodec: "mp3" }), { videoCodec: "rle" }).audioCodec).toBe("mp3");
  });

  it("選 RLE 時不能選影片品質，改回其他影片編碼時恢復原本的品質", () => {
    const rle = changeSettings(settings({ quality: "high" }), { videoCodec: "rle" });
    expect(qualityIssue(rle)).not.toBeNull();
    const back = changeSettings(rle, { videoCodec: "hevc" });
    expect(qualityIssue(back)).toBeNull();
    expect(back.quality).toBe("high");
  });

  it("AV1 只能用 mp4，mov 註明原因", () => {
    expect(containerIssue("mp4", settings({ videoCodec: "av1" }))).toBeNull();
    expect(containerIssue("mov", settings({ videoCodec: "av1" }))).toBe("AV1 只能用 mp4");
  });

  it.each(["h264", "hevc"] as const)("%s 兩種輸出格式都能用", (videoCodec) => {
    expect(containerIssue("mp4", settings({ videoCodec }))).toBeNull();
    expect(containerIssue("mov", settings({ videoCodec }))).toBeNull();
  });

  it("選 AV1 時自動切換成 mp4，聲音格式不變", () => {
    expect(changeSettings(settings({ container: "mov", audioCodec: "wav" }), { videoCodec: "av1" })).toEqual(
      settings({ videoCodec: "av1", container: "mp4", audioCodec: "wav" }),
    );
  });

  it("FLAC 只能用 mp4，選 mov 時註明原因", () => {
    expect(audioCodecIssue("flac", settings({ container: "mp4" }))).toBeNull();
    expect(audioCodecIssue("flac", settings({ container: "mov" }))).toBe("只能用 mp4");
  });

  it.each(["aac", "mp3", "wav"] as const)("%s 兩種輸出格式都能用", (codec) => {
    expect(audioCodecIssue(codec, settings({ container: "mp4" }))).toBeNull();
    expect(audioCodecIssue(codec, settings({ container: "mov" }))).toBeNull();
  });

  it("兩種輸出格式都能選，不受聲音格式影響", () => {
    expect(containerIssue("mov", settings({ audioCodec: "flac" }))).toBeNull();
    expect(containerIssue("mp4", settings({ audioCodec: "flac" }))).toBeNull();
  });

  it("選了 flac 再改成 mov 時，聲音格式改成 aac", () => {
    expect(changeSettings(settings({ audioCodec: "flac" }), { container: "mov" })).toEqual(
      settings({ container: "mov", audioCodec: "aac" }),
    );
  });

  it("相容時，改變設定不影響其他項目", () => {
    expect(changeSettings(settings({ audioCodec: "mp3" }), { container: "mov" })).toEqual(
      settings({ container: "mov", audioCodec: "mp3" }),
    );
  });
});

describe("記在本機的匯出設定", () => {
  it("AV1 配 mov 的紀錄改成 mp4", () => {
    const text = JSON.stringify(settings({ videoCodec: "av1", container: "mov" }));
    expect(parseSettings(text)).toEqual(settings({ videoCodec: "av1", container: "mp4" }));
  });

  it("不相容的組合改成相容的設定", () => {
    const text = JSON.stringify(settings({ container: "mov", audioCodec: "flac" }));
    expect(parseSettings(text)).toEqual(settings({ container: "mov", audioCodec: "aac" }));
  });

  it("存起來再讀取，內容相同", () => {
    const changed: ExportSettings = {
      resolution: "4k",
      quality: "low",
      fps: 24,
      videoCodec: "hevc",
      container: "mov",
      audioCodec: "wav",
    };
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
