import { useCallback, useRef, useState } from "react";
import { videoDir } from "@tauri-apps/api/path";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { errorMessage } from "../errorMessage";
import { filesExist } from "../files";
import { Timeline } from "../editor/timeline";
import { Asset } from "../library/asset";
import { TimelineSnapshot } from "../preview/previewClient";
import { ExportConfirmDialog } from "./ExportConfirmDialog";
import { ExportDialog, ExportForm } from "./ExportDialog";
import { ExportProgressDialog } from "./ExportProgressDialog";
import { cancelExport, exportVideo } from "./exportClient";
import { exportFilePath } from "./exportFile";
import { DEFAULT_SETTINGS, parseSettings, resolutionSize, serializeSettings, videoBitRate } from "./exportSettings";
import { Warning, exportWarnings, filesUsed } from "./exportWarnings";

const STORAGE_KEY = "export-settings";

interface Options {
  timeline: Timeline;
  /** timeline 的快照 */
  snapshot: TimelineSnapshot;
  assets: Asset[];
  projectName: string;
  /** 專案記錄的匯出目錄；還沒匯出過時是 null */
  exportDirectory: string | null;
  onExportDirectory: (directory: string) => void;
  /** 打開匯出窗口之前 */
  onOpen: () => void;
  onDone: () => void;
  onError: (message: string) => void;
}

/** 目前顯示的窗口 */
type Step = "settings" | "confirm" | "exporting";

/** 匯出的流程：匯出窗口 → 匯出確認窗口 → 匯出進度窗口。dialogs 是目前要顯示的窗口。 */
export function useExport(options: Options) {
  const [step, setStep] = useState<Step | null>(null);
  const [form, setForm] = useState<ExportForm>({ name: "", directory: null, settings: DEFAULT_SETTINGS });
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [percent, setPercent] = useState(0);
  const latest = useRef(options);
  latest.current = options;

  const path = form.directory === null ? null : exportFilePath(form.directory, form.name, form.settings.container);

  const open = useCallback(async () => {
    const { projectName, exportDirectory, onOpen } = latest.current;
    onOpen();
    // 沒有記錄時是 Windows 的「影片」資料夾
    const directory = exportDirectory ?? (await videoDir().catch(() => null));
    setForm({ name: projectName, directory, settings: parseSettings(localStorage.getItem(STORAGE_KEY)) });
    setStep("settings");
  }, []);
  const close = useCallback(() => setStep(null), []);
  const backToSettings = useCallback(() => setStep("settings"), []);

  const browse = async () => {
    const directory = await openDialog({ directory: true, multiple: false, defaultPath: form.directory ?? undefined });
    if (directory !== null) setForm((form) => ({ ...form, directory }));
  };

  /** 檢查需要注意的事，再打開匯出確認窗口 */
  const review = async () => {
    if (path === null) return;
    const { timeline, assets, onError } = latest.current;
    try {
      const used = filesUsed(timeline, assets);
      const [replaces, ...exists] = await filesExist([path, ...used]);
      setWarnings(exportWarnings({ timeline, assets, gone: used.filter((_, i) => !exists[i]), replaces }));
      setStep("confirm");
    } catch (e) {
      onError(`無法匯出：${errorMessage(e)}`);
    }
  };

  /** 記住設定並開始匯出 */
  const start = async () => {
    const { snapshot, assets, onExportDirectory, onDone, onError } = latest.current;
    const { directory, settings } = form;
    if (path === null || directory === null) return;
    onExportDirectory(directory);
    localStorage.setItem(STORAGE_KEY, serializeSettings(settings));
    setPercent(0);
    setStep("exporting");
    try {
      const outcome = await exportVideo(
        {
          path,
          snapshot,
          assetPaths: assets.map((a) => a.path),
          ...resolutionSize(settings.resolution),
          fps: settings.fps,
          videoBitRate: videoBitRate(settings),
          videoCodec: settings.videoCodec,
          container: settings.container,
          audioCodec: settings.audioCodec,
        },
        // 只留整數，數字沒變時不用重新顯示
        (progress) => setPercent(Math.floor(progress * 100)),
      );
      if (outcome === "finished") onDone();
    } catch (e) {
      onError(`匯出失敗：${errorMessage(e)}`);
    } finally {
      setStep(null);
    }
  };


  const dialogs = (
    <>
      {(step === "settings" || step === "confirm") && (
        <ExportDialog
          form={form}
          onChange={(changes) => setForm((form) => ({ ...form, ...changes }))}
          onBrowse={browse}
          onExport={review}
          onClose={close}
          covered={step === "confirm"}
        />
      )}
      {step === "confirm" && path !== null && (
        <ExportConfirmDialog
          settings={form.settings}
          path={path}
          warnings={warnings}
          onConfirm={start}
          onCancel={backToSettings}
        />
      )}
      {step === "exporting" && <ExportProgressDialog percent={percent} onCancel={cancelExport} />}
    </>
  );
  return {
    open,
    /** 有任何匯出相關的窗口開著 */
    active: step !== null,
    /** 正在產生影片，不能關閉視窗 */
    running: step === "exporting",
    dialogs,
  };
}
