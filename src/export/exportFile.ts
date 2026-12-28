/** 匯出的檔名和位置（純邏輯）。 */

const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/** 能不能當作 Windows 的檔名（不含副檔名）。規則和重新命名專案相同，見 Rust 的 project.rs。 */
export function isValidFileName(name: string): boolean {
  const trimmed = name.trim();
  // 保留名稱加上副檔名也不能用，例如 CON.txt
  const stem = trimmed.split(".")[0].trimEnd();
  return trimmed !== "" && !/[\\/:*?"<>|\p{Cc}]/u.test(trimmed) && !RESERVED.test(stem);
}

/** 要產生的檔案的完整位置，name 不含副檔名。 */
export function exportFilePath(directory: string, name: string, extension: string): string {
  const file = `${name.trim()}.${extension}`;
  return directory.endsWith("\\") ? directory + file : `${directory}\\${file}`;
}
