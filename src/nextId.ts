/** 比現有 id 結尾的數字都大的下一個數字；新 id 用它就不會和現有的重複。 */
export function nextIdNumber(ids: string[]): number {
  const numbers = ids.map((id) => Number(/\d+$/.exec(id)?.[0] ?? 0));
  // 大到不精確的數字不可能和新的 id 重複
  return Math.max(0, ...numbers.filter(Number.isSafeInteger)) + 1;
}
