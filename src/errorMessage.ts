/** 顯示給使用者的錯誤訊息；Rust 的 command 失敗時丟出的是文字。 */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
