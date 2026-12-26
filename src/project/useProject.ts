import { useCallback, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Track } from "../editor/timeline";
import { Asset, fileName, loadAsset } from "../library/asset";
import { PROJECT_EXTENSION, SavedAsset, parseProject, projectName, serializeProject } from "./projectFile";

const FILE_FILTERS = [{ name: "影片剪輯器專案", extensions: [PROJECT_EXTENSION] }];

interface Options {
  assets: Asset[];
  tracks: Track[];
  /** 開啟專案後，換成專案檔裡的內容 */
  onOpened: (assets: Asset[], tracks: Track[]) => void;
  onError: (message: string) => void;
}

/** 專案檔的位置，以及儲存、開啟等操作。同一時間只進行一個操作。 */
export function useProject(options: Options) {
  const [path, setPath] = useState<string | null>(null);
  const [exportDirectory, setExportDirectory] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const latest = useRef({ ...options, path, exportDirectory });
  latest.current = { ...options, path, exportDirectory };

  /** 寫入專案檔；失敗時顯示訊息，回傳有沒有成功。 */
  const writeTo = useCallback(async (target: string): Promise<boolean> => {
    const { assets, tracks, exportDirectory, onError } = latest.current;
    try {
      const relativePaths = await invoke<(string | null)[]>("relative_paths", {
        project: target,
        paths: assets.map((a) => (a.missing ? a.missing.relativeTarget : a.path)),
      });
      const saved = assets.map((asset, i) => toSavedAsset(asset, relativePaths[i]));
      const contents = serializeProject({ exportDirectory, assets: saved, tracks });
      await invoke("write_project", { path: target, contents });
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
      const assets = await locateAssets(source, project.assets);
      latest.current.onOpened(assets, project.tracks);
      setPath(source);
      setExportDirectory(project.exportDirectory);
    } catch (e) {
      latest.current.onError(`無法開啟 ${fileName(source)}：${errorMessage(e)}`);
    } finally {
      setOpening(false);
    }
  }, []);

  const pickAndOpen = useCallback(async () => {
    const source = await open({ multiple: false, directory: false, filters: FILE_FILTERS });
    if (source !== null) await openFrom(source);
  }, [openFrom]);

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
  const actions = useMemo(() => {
    const exclusive =
      <Args extends unknown[]>(action: (...args: Args) => Promise<unknown>) =>
      async (...args: Args) => {
        if (busy.current) return;
        busy.current = true;
        try {
          await action(...args);
        } catch (e) {
          latest.current.onError(errorMessage(e));
        } finally {
          busy.current = false;
        }
      };
    return {
      save: exclusive(saveProject),
      saveAs: exclusive(saveAs),
      open: exclusive(pickAndOpen),
      rename: exclusive(rename),
      reveal: exclusive(reveal),
    };
  }, [saveProject, saveAs, pickAndOpen, rename, reveal]);

  return { name: projectName(path), hasFile: path !== null, opening, ...actions };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function toSavedAsset(asset: Asset, relativePath: string | null): SavedAsset {
  const { id, path, duration, width, height, hasAudio } = asset;
  return { id, type: "video", path, relativePath, duration, width, height, hasAudio };
}

interface ResolvedLocation {
  found: string | null;
  relativeTarget: string | null;
}

/** 找出專案檔裡每個素材現在的位置，並重新產生縮圖。找不到或讀不了的標示成遺失。 */
async function locateAssets(project: string, saved: SavedAsset[]): Promise<Asset[]> {
  const locations = await invoke<ResolvedLocation[]>("resolve_assets", {
    project,
    assets: saved.map(({ path, relativePath }) => ({ path, relativePath })),
  });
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
