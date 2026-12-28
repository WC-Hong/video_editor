import { describe, expect, it } from "vitest";
import { addRecentLut, lutChoices, parseLutList, removeLuts, serializeLutList, shownLut } from "./lutList";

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

describe("combobox", () => {
  it("片段還沒選過 LUT 時，先選好最近使用的", () => {
    expect(shownLut(null, ["a.cube", "b.cube"])).toEqual({ path: "a.cube" });
    expect(shownLut({ path: "c.cube" }, ["a.cube"])).toEqual({ path: "c.cube" });
    expect(shownLut(null, [])).toBeNull();
  });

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
