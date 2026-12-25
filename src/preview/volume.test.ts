import { describe, expect, it } from "vitest";
import { DEFAULT_VOLUME, audibleLevel, parseVolume, serializeVolume, setLevel, toggleMute } from "./volume";

const at = (level: number) => setLevel(DEFAULT_VOLUME, level);

describe("音量控制器", () => {
  it("一開始是 100，沒有靜音", () => {
    expect(audibleLevel(DEFAULT_VOLUME)).toBe(100);
  });

  it("音量 70 時靜音變成 0，再點一次恢復成 70", () => {
    const muted = toggleMute(at(70));
    expect(audibleLevel(muted)).toBe(0);
    expect(audibleLevel(toggleMute(muted))).toBe(70);
  });

  it("音量條拉到 0 後點喇叭，恢復成 50", () => {
    expect(audibleLevel(at(0))).toBe(0);
    expect(audibleLevel(toggleMute(at(0)))).toBe(50);
  });

  it("靜音時拖動音量條會解除靜音，並使用新的音量", () => {
    const dragged = setLevel(toggleMute(at(70)), 30);
    expect(audibleLevel(dragged)).toBe(30);
    // 之後靜音再恢復，也是新的音量
    expect(audibleLevel(toggleMute(toggleMute(dragged)))).toBe(30);
  });
});

describe("儲存音量", () => {
  it("音量 70 時靜音，還原後仍是靜音，點喇叭恢復成 70", () => {
    const restored = parseVolume(serializeVolume(toggleMute(at(70))));
    expect(audibleLevel(restored)).toBe(0);
    expect(audibleLevel(toggleMute(restored))).toBe(70);
  });

  it("沒有靜音時還原成同樣的音量", () => {
    expect(audibleLevel(parseVolume(serializeVolume(at(35))))).toBe(35);
  });

  it.each([
    null,
    "",
    "不是 JSON",
    "null",
    "70",
    "{}",
    '{"level":"70","muted":false}',
    '{"level":-1,"muted":false}',
    '{"level":101,"muted":false}',
    '{"level":70}',
  ])("沒有儲存或內容無效（%s）時是 100", (saved) => {
    expect(audibleLevel(parseVolume(saved))).toBe(100);
  });
});
