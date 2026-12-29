import { describe, expect, it } from "vitest";
import { NO_COLOR } from "./color";
import { addRecentLut, canApplyLut, lutChoices, parseLutList, removeLuts, selectedLut, serializeLutList } from "./lutList";

const paths = (count: number) => Array.from({ length: count }, (_, i) => `D:\\LUT\\${i}.cube`);

describe("用過的 LUT", () => {
  it("最近用的排最前面", () => {
    expect(addRecentLut(["a.cube", "b.cube"], "c.cube")).toEqual(["c.cube", "a.cube", "b.cube"]);
    expect(addRecentLut(["a.cube", "b.cube", "c.cube"], "b.cube")).toEqual(["b.cube", "a.cube", "c.cube"]);
  });

  it("最多 10 個，刪除最久沒用的", () => {
    const list = addRecentLut(paths(10), "new.cube");
    expect(list).toHaveLength(10);
    expect(list[0]).toBe("new.cube");
    expect(list.at(-1)).toBe("D:\\LUT\\8.cube");
  });

  it("不分大小寫的相同路徑只留一個", () => {
    expect(addRecentLut(["D:\\LUT\\A.cube", "D:\\b.cube"], "d:\\lut\\a.CUBE")).toEqual(["d:\\lut\\a.CUBE", "D:\\b.cube"]);
  });

  it("可以移除找不到的檔案", () => {
    expect(removeLuts(["a.cube", "b.cube", "c.cube"], ["B.cube"])).toEqual(["a.cube", "c.cube"]);
  });
});

describe("LUT 清單的紀錄", () => {
  it("存檔後再讀取，內容不變", () => {
    expect(parseLutList(serializeLutList(paths(3)))).toEqual(paths(3));
  });

  it.each([
    ["沒有紀錄", null],
    ["不是 JSON", "{"],
    ["不是陣列", '{"0":"a.cube"}'],
    ["null", "null"],
    ["有不是文字的內容", '["a.cube", 3]'],
  ])("紀錄無效時是空的：%s", (_name, saved) => {
    expect(parseLutList(saved)).toEqual([]);
  });

  it("紀錄裡重複或太多時，仍符合清單的規則", () => {
    expect(parseLutList(JSON.stringify(["a.cube", "A.cube", ...paths(12)]))).toEqual(["a.cube", ...paths(9)]);
  });
});

describe("選好但還沒套用的 LUT", () => {
  const a = { path: "D:\\a.cube" };
  const b = { path: "D:\\b.cube" };
  const using = (lut: typeof a | null) => ({ id: "clip-1", color: { ...NO_COLOR, lut, lutEnabled: lut !== null } });

  it("還沒選時，是片段使用的 LUT，沒有東西可以套用", () => {
    expect(selectedLut(using(a), null)).toBe(a);
    expect(canApplyLut(using(a).color, a)).toBe(false);
    expect(selectedLut({ id: "clip-1" }, null)).toBeNull();
    expect(canApplyLut(NO_COLOR, null)).toBe(false);
  });

  it("選了另一個 LUT 或「無」，等著套用", () => {
    const clip = using(a);
    expect(selectedLut(clip, { clipId: "clip-1", from: a, lut: b })).toBe(b);
    expect(canApplyLut(clip.color, b)).toBe(true);
    expect(selectedLut(clip, { clipId: "clip-1", from: a, lut: null })).toBeNull();
    expect(canApplyLut(clip.color, null)).toBe(true);
    expect(canApplyLut(NO_COLOR, a)).toBe(true);
  });

  it("選回已經套用的 LUT 時，沒有東西可以套用", () => {
    expect(canApplyLut(using(a).color, { path: "d:\\A.cube" })).toBe(false);
  });

  it("改選另一個片段，或片段的 LUT 改變（套用、復原）後作廢", () => {
    expect(selectedLut({ ...using(a), id: "clip-2" }, { clipId: "clip-1", from: a, lut: b })).toBe(a);
    expect(selectedLut(using(b), { clipId: "clip-1", from: a, lut: null })).toBe(b);
  });

  it("開啟專案時找不到的 LUT 沒有套用，可以再按一次套用", () => {
    expect(canApplyLut({ ...NO_COLOR, lut: a, lutEnabled: false }, a)).toBe(true);
  });
});

describe("combobox", () => {

  it("列出清單，不見的不能選", () => {
    expect(lutChoices(null, ["D:\\a.cube", "D:\\b.cube"], ["d:\\B.cube"])).toEqual([
      { path: "D:\\a.cube", missing: false },
      { path: "D:\\b.cube", missing: true },
    ]);
  });

  it("片段使用的 LUT 不在清單裡時，也列出來", () => {
    const choices = lutChoices({ path: "D:\\old.cube" }, ["D:\\a.cube"], []);
    expect(choices.map((c) => c.path)).toEqual(["D:\\old.cube", "D:\\a.cube"]);
    expect(lutChoices({ path: "d:\\A.cube" }, ["D:\\a.cube"], [])).toHaveLength(1);
  });
});
