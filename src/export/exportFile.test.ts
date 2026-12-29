import { describe, expect, it } from "vitest";
import { exportFilePath, isValidFileName } from "./exportFile";

describe("匯出的檔名", () => {
  it.each(["我的 影片", "a", "v1.5", "COM", "COM10", "console", "LPT0", " 前後空白 "])("可以使用：%s", (name) => {
    expect(isValidFileName(name)).toBe(true);
  });

  // 和 Rust 重新命名專案的測試相同
  it.each(["", "  ", "..\\b", "a/b", "a:b", "a?", "a*", 'a"b', "<a>", "a|b", "a\nb", "CON", "nul", "lpt1.x", "Com9"])(
    "不能使用：%j",
    (name) => {
      expect(isValidFileName(name)).toBe(false);
    },
  );
});

describe("匯出的位置", () => {
  it("是資料夾加上檔名，副檔名自動加上", () => {
    expect(exportFilePath("D:\\輸出", "我的專案", "mp4")).toBe("D:\\輸出\\我的專案.mp4");
    expect(exportFilePath("D:\\", " v1.5 ", "mp4")).toBe("D:\\v1.5.mp4");
  });
});
