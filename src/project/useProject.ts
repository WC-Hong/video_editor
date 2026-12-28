import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Track } from "../editor/timeline";
import { Asset, fileName, loadAsset } from "../library/asset";
import {
  PROJECT_EXTENSION,
  ProjectContent,
  ResolvedLocation,
  SavedAsset,
  directoryOf,
  exportPath,
  locateLuts,
  lutsOf,
  mapLuts,
  parseProject,
  projectName,
  sameContent,
  serializeProject,
} from "./projectFile";
import { UnsavedAnswer } from "./UnsavedDialog";

const FILE_FILTERS = [{ name: "影片剪輯器專案", extensions: [PROJECT_EXTENSION] }];
const EXPORT_FILTERS = [{ name: "MP4 影片", extensions: ["mp4"] }];

interface Options {
  assets: Asset[];
  tracks: Track[];
  /** 開啟專案後，換成專案檔裡的內容 */
  onOpened: (assets: Asset[], tracks: Track[]) => void;
  onError: (message: string) => void;
  /** 等正在匯入的素材都加進專案 */
  importsDone: () => Promise<unknown>;
}

/** 專案檔的位置，以及儲存、開啟等操作。同一時間只進行一個操作。 */
export function useProject(options: Options) {
  const [path, setPath] = useState<string | null>(null);
  const [exportDirectory, setExportDirectory] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const latest = useRef({ ...options, path, exportDirectory });
  latest.current = { ...options, path, exportDirectory };

  /** 上次儲存或開啟時的內容；一開始是空的新專案 */
  const [initialContent] = useState<ProjectContent>(() => ({
    exportDirectory: null,
    assets: options.assets,
    tracks: options.tracks,
  }));
  const savedContent = useRef(initialContent);

  /** 寫入專案檔；失敗時顯示訊息，回傳有沒有成功。 */
  const writeTo = useCallback(async (target: string): Promise<boolean> => {
    const { assets, tracks, exportDirectory, onError } = latest.current;
    try {
      // 遺失的檔案保留原本的相對位置
      const relativePaths = await invoke<(string | null)[]>("relative_paths", {
        project: target,
        paths: [...assets, ...lutsOf(tracks)].map((f) => (f.missing ? f.missing.relativeTarget : f.path)),
      });
      const savedAssets = assets.map((asset, i) => toSavedAsset(asset, relativePaths[i]));
      const savedTracks = mapLuts(tracks, (color, { path }, i) => ({
        ...color,
        lut: { path, relativePath: relativePaths[assets.length + i] },
      }));
      const contents = serializeProject({ exportDirectory, assets: savedAssets, tracks: savedTracks });
      await invoke("write_project", { path: target, contents });
      // 寫入時又有新的修改的話，仍算有未儲存的修改
      savedContent.current = { exportDirectory, assets, tracks };
      setPath(target);
      return true;
    } catch (e) {
      onError(`儲存失敗：${errorMessage(e)}`);
      return false;
    }
  }, []);

  const saveAs = useCallback(async (): Promise<boolean> => {
    const { path } = latest.current;
    const target = await save({
      filters: FILE_FILTERS,
      defaultPath: path ?? `${projectName(null)}.${PROJECT_EXTENSION}`,
    });
    return target !== null && writeTo(target);
  }, [writeTo]);

  /** 第一次儲存時選擇位置，之後存到同一個檔案。回傳有沒有儲存成功。 */
  const saveProject = useCallback(async (): Promise<boolean> => {
    const { path } = latest.current;
    return path === null ? saveAs() : writeTo(path);
  }, [saveAs, writeTo]);

  /** 開啟專案檔；失敗時顯示訊息，目前的專案不變。 */
  const openFrom = useCallback(async (source: string) => {
    setOpening(true);
    try {
      const project = parseProject(await invoke<string>("read_project", { path: source }));
      const [assets, lutLocations] = await Promise.all([
        locateAssets(source, project.assets),
        resolveFiles(source, lutsOf(project.tracks)),
      ]);
      // 找不到的 LUT 會關閉「套用」；從這裡開始才算修改
      const { tracks, missing } = locateLuts(project.tracks, lutLocations);
      savedContent.current = { exportDirectory: project.exportDirectory, assets, tracks };
      latest.current.onOpened(assets, tracks);
      setPath(source);
      setExportDirectory(project.exportDirectory);
      if (missing.length > 0) {
        latest.current.onError(`找不到這些 LUT，已關閉使用它們的片段的「套用」：\n${missing.join("\n")}`);
      }
    } catch (e) {
      latest.current.onError(`無法開啟 ${fileName(source)}：${errorMessage(e)}`);
    } finally {
      setOpening(false);
    }
  }, []);

  const [prompt, setPrompt] = useState<{ answer: (answer: UnsavedAnswer) => void } | null>(null);

  /** 有未儲存的修改時詢問使用者。回傳可不可以丟掉目前的內容。 */
  const confirmDiscard = useCallback(async (): Promise<boolean> => {
    await latest.current.importsDone();
    if (sameContent(savedContent.current, latest.current)) return true;
    const answer = await new Promise<UnsavedAnswer>((resolve) => setPrompt({ answer: resolve }));
    setPrompt(null);
    if (answer === "save") return saveProject();
    return answer === "discard";
  }, [saveProject]);

  const pickAndOpen = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    const source = await open({ multiple: false, directory: false, filters: FILE_FILTERS });
    if (source !== null) await openFrom(source);
  }, [openFrom, confirmDiscard]);

  /** 選擇匯出的位置，並把目錄記在專案裡。還不會產生影片。 */
  const pickExport = useCallback(async () => {
    const { path, exportDirectory } = latest.current;
    const target = await save({
      filters: EXPORT_FILTERS,
      defaultPath: exportPath(exportDirectory, projectName(path)),
    });
    if (target !== null) setExportDirectory(directoryOf(target));
  }, []);

  /** 直接修改硬碟上的檔名，name 不含副檔名。 */
  const rename = useCallback(async (name: string) => {
    const { path } = latest.current;
    if (path === null || name.trim() === projectName(path)) return;
    setPath(await invoke<string>("rename_project", { path, name }));
  }, []);

  const reveal = useCallback(async () => {
    const { path } = latest.current;
    if (path !== null) await revealItemInDir(path);
  }, []);

  // 正在進行一個操作時，忽略其他操作（例如連按兩次 Ctrl+S）
  const busy = useRef(false);
  const runExclusive = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busy.current) return undefined;
    busy.current = true;
    try {
      return await action();
    } catch (e) {
      latest.current.onError(errorMessage(e));
      return undefined;
    } finally {
      busy.current = false;
    }
  }, []);
  const actions = useMemo(() => {
    const exclusive =
      <Args extends unknown[]>(action: (...args: Args) => Promise<unknown>) =>
      (...args: Args) =>
        runExclusive(() => action(...args));
    return {
      save: exclusive(saveProject),
      saveAs: exclusive(saveAs),
      open: exclusive(pickAndOpen),
      rename: exclusive(rename),
      reveal: exclusive(reveal),
      exportVideo: exclusive(pickExport),
      openStartup: exclusive(async () => {
        const source = await invoke<string | null>("startup_project");
        if (source !== null) await openFrom(source);
      }),
    };
  }, [runExclusive, saveProject, saveAs, pickAndOpen, rename, reveal, pickExport, openFrom]);

  // 雙擊專案檔啟動程式時，開啟那個專案。只在啟動時檢查一次
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void actions.openStartup();
  }, [actions]);

  // 關閉視窗之前先詢問
  useEffect(() => {
    const canClose = async () => {
      // 正在儲存或詢問時，沒有修改才能直接關閉
      if (busy.current) return sameContent(savedContent.current, latest.current);
      return (await runExclusive(confirmDiscard)) ?? false;
    };
    const unlisten = getCurrentWindow().onCloseRequested(async (e) => {
      if (!(await canClose())) e.preventDefault();
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, [confirmDiscard, runExclusive]);

  return {
    name: projectName(path),
    hasFile: path !== null,
    opening,
    /** 正在詢問要不要儲存修改時，用來回答的函式 */
    answerUnsaved: prompt?.answer,
    ...actions,
  };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function toSavedAsset(asset: Asset, relativePath: string | null): SavedAsset {
  const { id, path, duration, width, height, hasAudio } = asset;
  return { id, type: "video", path, relativePath, duration, width, height, hasAudio };
}

/** 找出專案檔裡每個檔案現在的位置 */
function resolveFiles(
  project: string,
  files: { path: string; relativePath: string | null }[],
): Promise<ResolvedLocation[]> {
  return invoke("resolve_files", {
    project,
    files: files.map(({ path, relativePath }) => ({ path, relativePath })),
  });
}

/** 找出專案檔裡每個素材現在的位置，並重新產生縮圖。找不到或讀不了的標示成遺失。 */
async function locateAssets(project: string, saved: SavedAsset[]): Promise<Asset[]> {
  const locations = await resolveFiles(project, saved);
  return Promise.all(
    saved.map(async ({ type: _type, relativePath: _relativePath, ...asset }, i) => {
      const { found, relativeTarget } = locations[i];
      const path = found ?? asset.path;
      const located = { ...asset, path, name: fileName(path) };
      try {
        if (found !== null) return { ...located, thumbnail: (await loadAsset(found)).thumbnail };
      } catch (e) {
        console.error("讀取素材失敗", e);
      }
      return { ...located, thumbnail: "", missing: { relativeTarget: found ?? relativeTarget } };
    }),
  );
}
