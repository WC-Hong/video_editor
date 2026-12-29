import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLut } from "./color/useLut";
import { Editor, EditorHandle } from "./editor/Editor";
import { EditToolbarProps } from "./editor/EditToolbar";
import { useDraft } from "./editor/useDraft";
import { DEFAULT_PX_PER_SECOND, clipHeight, locateTimelinePoint } from "./editor/layout";
import { edit, redo, startHistory, undo } from "./editor/history";
import { clearFilmstrips } from "./editor/useFilmstrip";
import { clearWaveforms } from "./editor/useWaveform";
import { ctrlVTarget } from "./editor/pasteTarget";
import {
  Clip,
  Timeline,
  adjustColor,
  canFreeze,
  canReverse,
  canSplit,
  copySelection,
  createTimeline,
  cutSelection,
  deleteSelection,
  insertFreeze,
  isInside,
  moveClip,
  openTimeline,
  paste,
  placeClip,
  resetColor,
  selectedClip,
  split,
  splitAndDelete,
  timelineDuration,
  transformClip,
} from "./editor/timeline";
import { useExport } from "./export/useExport";
import { clampEditorHeight, clampLibraryWidth } from "./layout/panelSizes";
import { usePanelSizes } from "./layout/usePanelSizes";
import { useWindowSize } from "./layout/useWindowSize";
import { useSplitterDrag } from "./layout/useSplitterDrag";
import { Asset, addAssets, loadAssets } from "./library/asset";
import { Library, LibraryGroup } from "./library/Library";
import { Preview } from "./preview/Preview";
import { TimelineSnapshot, toAudioSnapshot, toSnapshot } from "./preview/previewClient";
import { useCrop } from "./preview/useCrop";
import { useReverse } from "./reverse/useReverse";
import { useFullscreen } from "./preview/useFullscreen";
import { usePlayback } from "./preview/usePlayback";
import { useVolume } from "./preview/useVolume";
import { audibleLevel } from "./preview/volume";
import { ProjectBar } from "./project/ProjectBar";
import { UnsavedDialog } from "./project/UnsavedDialog";
import { useProject } from "./project/useProject";
import { Transform, mirror, rotateRight } from "./shape/shape";
import { AlertDialog } from "./ui/AlertDialog";
import { startPointerDrag } from "./ui/pointerDrag";
import { Toast } from "./ui/Toast";
import "./App.css";

/** 拖動中跟著滑鼠的片段外框 */
interface DragGhost {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

/** Ctrl+'+'／Ctrl+'-'（主鍵盤和數字鍵盤）要縮放幾格；不是縮放的快捷鍵時是 null。 */
function zoomSteps(e: KeyboardEvent): number | null {
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  // 主鍵盤不按 Shift 時，'+' 鍵的 key 是 '='
  if (e.key === "+" || e.key === "=") return 1;
  if (e.key === "-" || e.key === "_") return -1;
  return null;
}

function App() {
  // 記錄使用者拖出來的大小，顯示時才限制在視窗允許的範圍內：
  // 進出全螢幕時視窗大小會變，回到原本的視窗後面板大小要和原本一樣
  const [panelSizes, setPanelSizes] = usePanelSizes();
  const windowSize = useWindowSize();
  const libraryWidth = clampLibraryWidth(panelSizes.libraryWidth, windowSize.width);
  const editorHeight = clampEditorHeight(panelSizes.editorHeight, windowSize.height);
  const [assets, setAssets] = useState<Asset[]>([]);
  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const [toast, setToast] = useState<string | null>(null);
  const [history, setHistory] = useState(() => startHistory(createTimeline()));
  const { timeline } = history;
  const setTimeline = useCallback(
    (update: (timeline: Timeline) => Timeline) => setHistory((h) => edit(h, update)),
    [],
  );
  const [playhead, setPlayhead] = useState(0);
  const [pxPerSecond, setPxPerSecond] = useState(DEFAULT_PX_PER_SECOND);
  const [ghost, setGhost] = useState<DragGhost | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const closeAlert = useCallback(() => setAlertMessage(null), []);

  const [libraryGroup, setLibraryGroup] = useState<LibraryGroup>("media");
  const { drafted, ...draft } = useDraft(timeline, setTimeline);
  const lut = useLut({ onEdit: setTimeline, onError: setAlertMessage });
  const sizeOf = useCallback((assetId: string) => assetMap.get(assetId), [assetMap]);
  // 只有軌道和片段改變時才需要更新快照（選取、剪貼簿改變時不用）
  const snapshot = useMemo(() => toSnapshot(drafted, assetMap), [drafted.tracks, assetMap]);
  // 只改變片段的外觀時沿用同一份，播放中調整時聲音才不會中斷
  const audioKey = useMemo(() => JSON.stringify(toAudioSnapshot(snapshot)), [snapshot]);
  const audioSnapshot = useMemo(() => JSON.parse(audioKey) as TimelineSnapshot, [audioKey]);
  const selection = selectedClip(drafted)?.clip;
  const [volume, setVolume] = useVolume();
  const { fullscreen, toggle: toggleFullscreen, exit: exitFullscreen } = useFullscreen();
  const playback = usePlayback({
    playhead,
    setPlayhead,
    snapshot: audioSnapshot,
    end: timelineDuration(timeline),
    level: audibleLevel(volume),
  });
  const { pause, toggle: togglePlay, skip } = playback;
  // 播放時不產生幀圖和波形
  useEffect(() => void invoke("pause_clip_images", { paused: playback.playing }), [playback.playing]);
  const crop = useCrop({ timeline, sizeOf, onEdit: setTimeline, onStart: pause });
  const reverse = useReverse({ assets: assetMap, onEdit: setTimeline, onStart: pause, onError: setAlertMessage });
  // 倒放檔產生好之後，內容雖然相同，也要重新顯示
  const refreshed = useMemo(() => ({ ...snapshot }), [snapshot, reverse.restoreCount]);
  const previewSnapshot = useMemo(
    () => (crop.shown === timeline ? refreshed : toSnapshot(crop.shown, assetMap)),
    [crop.shown, timeline, refreshed, assetMap],
  );
  // 使用者自己移動時間游標時暫停播放
  const seek = useCallback(
    (time: number) => {
      pause();
      setPlayhead(time);
    },
    [pause],
  );

  /** 正在進行的匯入。開啟別的專案或關閉視窗之前要等它們完成，素材才不會跑到別的專案或不見 */
  const imports = useRef<Promise<unknown>>(Promise.resolve());
  // 每次開啟專案就換一個編輯區，捲動位置和選單才會重來
  const [openCount, setOpenCount] = useState(0);
  const project = useProject({
    assets,
    tracks: timeline.tracks,
    onOpened: (assets, tracks) => {
      seek(0);
      clearFilmstrips();
      clearWaveforms();
      setAssets(assets);
      setHistory(startHistory(openTimeline(tracks)));
      setOpenCount((n) => n + 1);
      reverse.restore(tracks, assets);
    },
    onError: setAlertMessage,
    importsDone: () => imports.current,
  });
  const { save: saveProject, open: openProject } = project;
  const exporting = useExport({
    timeline,
    snapshot,
    assets,
    projectName: project.name,
    exportDirectory: project.exportDirectory,
    onExportDirectory: project.setExportDirectory,
    onOpen: pause,
    onDone: () => setToast("匯出完成"),
    onError: setAlertMessage,
  });
  const { blockClose } = project;
  const working = exporting.running || reverse.running;
  useEffect(() => blockClose(working), [blockClose, working]);
  /** 有東西蓋住整個視窗時，快捷鍵都沒有作用 */
  const blocked =
    project.opening ||
    project.answerUnsaved !== undefined ||
    alertMessage !== null ||
    exporting.active ||
    reverse.running;

  // 鍵盤快捷鍵要讀到最新的狀態
  const latest = useRef({ timeline, playhead, pxPerSecond });
  latest.current = { timeline, playhead, pxPerSecond };
  const editorRef = useRef<EditorHandle>(null);
  const mousePos = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onMove = (e: PointerEvent) => (mousePos.current = { x: e.clientX, y: e.clientY });
    const onLeave = () => (mousePos.current = null);
    window.addEventListener("pointermove", onMove);
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const zoom = zoomSteps(e);
      const key = e.key.toLowerCase();
      const projectKey = e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (key === "s" || key === "o");
      // 正在輸入文字（重新命名、匯出的檔名）時，按鍵都給輸入框，只擋掉 WebView 自己的功能
      if (e.target instanceof HTMLInputElement && e.target.type === "text") {
        if (zoom !== null || projectKey) e.preventDefault();
        return;
      }
      if (blocked) {
        // Enter、空白鍵和 Tab 要留給對話框的按鈕
        if (e.ctrlKey) e.preventDefault();
        return;
      }
      if (e.code === "Space" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        e.preventDefault();
        if (!e.repeat) togglePlay();
        return;
      }
      // 不論能不能編輯，都不讓 WebView 縮放整個頁面，或用它自己的儲存、開啟功能
      if (zoom !== null || projectKey) e.preventDefault();
      // 全螢幕預覽時看不到編輯區，只有空白鍵和 Esc 有作用。編輯快捷鍵都要放在這之後
      if (fullscreen) {
        if (e.key === "Escape") exitFullscreen();
        return;
      }
      if (zoom !== null) {
        editorRef.current?.zoomAtPlayhead(zoom);
        return;
      }
      if (projectKey) {
        if (!e.repeat) void (key === "s" ? saveProject() : openProject());
        return;
      }
      if (e.key === "Delete" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        e.preventDefault();
        setTimeline(deleteSelection);
        return;
      }
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (key === "z") {
        e.preventDefault();
        setHistory(e.shiftKey ? redo : undo);
        return;
      }
      if (e.shiftKey) return;
      if (key === "x") {
        e.preventDefault();
        setTimeline(cutSelection);
      } else if (key === "c") {
        e.preventDefault();
        setTimeline(copySelection);
      } else if (key === "b") {
        e.preventDefault();
        const { playhead } = latest.current;
        setTimeline((t) => split(t, playhead));
      } else if (key === "v") {
        e.preventDefault();
        const { timeline, playhead, pxPerSecond } = latest.current;
        const pos = mousePos.current;
        const mouse = pos && locateTimelinePoint(pos.x, pos.y, pxPerSecond);
        const result = ctrlVTarget(timeline, mouse, playhead);
        if (result.kind === "selectTrackWarning") {
          setAlertMessage("請選擇軌道");
        } else {
          setTimeline((t) => paste(t, result.target));
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, fullscreen, exitFullscreen, setTimeline, blocked, saveProject, openProject]);

  // 不顯示 WebView 預設的右鍵選單
  useEffect(() => {
    const prevent = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", prevent);
    return () => window.removeEventListener("contextmenu", prevent);
  }, []);

  const startLibraryResize = useSplitterDrag(
    useCallback(
      (e: PointerEvent) => {
        const libraryWidth = clampLibraryWidth(e.clientX, window.innerWidth);
        setPanelSizes((sizes) => ({ ...sizes, libraryWidth }));
      },
      [setPanelSizes],
    ),
  );
  const startEditorResize = useSplitterDrag(
    useCallback(
      (e: PointerEvent) => {
        const editorHeight = clampEditorHeight(window.innerHeight - e.clientY, window.innerHeight);
        setPanelSizes((sizes) => ({ ...sizes, editorHeight }));
      },
      [setPanelSizes],
    ),
  );

  const importAssets = (paths: string[]) => {
    // 對話框或開啟中的畫面蓋住視窗時，仍然可以從檔案總管拖檔案進來
    if (blocked) return;
    const load = async () => {
      const { loaded, skipped } = await loadAssets(paths);
      // 立刻更新，等待匯入完成的人才看得到新的素材
      flushSync(() => setAssets((prev) => addAssets(prev, loaded)));
      if (skipped.length > 0) setToast(`已略過不支援的檔案：${skipped.join("、")}`);
    };
    imports.current = Promise.all([imports.current, load()]);
  };
  const clearToast = useCallback(() => setToast(null), []);

  // 把素材從素材庫拖到軌道上：放在滑鼠所在的軌道和時間點，在軌道邊緣時新增一條軌道
  const dragAsset = (asset: Asset, e: React.PointerEvent) => {
    const width = asset.duration * pxPerSecond;
    const height = clipHeight("video");
    const follow = (ev: PointerEvent) => setGhost({ x: ev.clientX, y: ev.clientY, width, height, label: asset.name });
    startPointerDrag(e, {
      onStart: follow,
      onMove: follow,
      onEnd: (ev, dragged) => {
        setGhost(null);
        if (!dragged) return;
        const point = locateTimelinePoint(ev.clientX, ev.clientY, pxPerSecond);
        if (point?.kind === "track") {
          setTimeline((t) => placeClip(t, asset, point));
        }
      },
    });
  };

  // 拖動軌道上的片段：左右改變時間，上下換軌道，拖到軌道邊緣或時間尺上則新增一條軌道
  const dragClip = (clip: Clip, e: React.PointerEvent) => {
    const grabOffsetPx = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const grabTime = locateTimelinePoint(e.clientX, e.clientY, pxPerSecond)?.time ?? clip.start;
    const width = clip.duration * pxPerSecond;
    const height = clipHeight(clip.type);
    const label = assetMap.get(clip.assetId)?.name ?? "";
    const follow = (ev: PointerEvent) =>
      setGhost({ x: ev.clientX - grabOffsetPx, y: ev.clientY, width, height, label });
    startPointerDrag(e, {
      onStart: follow,
      onMove: follow,
      onEnd: (ev, dragged) => {
        setGhost(null);
        if (!dragged) return;
        const point = locateTimelinePoint(ev.clientX, ev.clientY, pxPerSecond);
        if (!point) return;
        // 加上滑鼠移動的時間，不從像素換算起點：拖回原位時才會和原本完全相同
        const time = Math.max(0, clip.start + (point.time - grabTime));
        setTimeline((t) => moveClip(t, clip.id, { ...point, time }));
      },
    });
  };

  const isVideo = selection?.type === "video";
  const selectedAsset = selection && assetMap.get(selection.assetId);
  const transformSelection = (change: (t: Transform) => Transform) => ({
    onClick: () => selection && setTimeline((t) => transformClip(t, selection.id, change)),
  });
  const cannotSplit = !canSplit(timeline, playhead);
  const toolbar: EditToolbarProps = {
    undo: { onClick: () => setHistory(undo), disabled: history.past.length === 0 },
    redo: { onClick: () => setHistory(redo), disabled: history.future.length === 0 },
    split: { onClick: () => setTimeline((t) => split(t, playhead)), disabled: cannotSplit },
    deleteLeft: { onClick: () => setTimeline((t) => splitAndDelete(t, playhead, "left")), disabled: cannotSplit },
    deleteRight: { onClick: () => setTimeline((t) => splitAndDelete(t, playhead, "right")), disabled: cannotSplit },
    remove: { onClick: () => setTimeline(deleteSelection), disabled: !selection },
    picture: isVideo
      ? {
          crop: {
            onClick: () => (crop.active ? crop.done() : crop.start(selection.id)),
            // 看得到這個片段的畫面才能裁切
            disabled: !isInside(selection, playhead) || !selectedAsset || selectedAsset.missing !== undefined,
          },
          freeze: {
            onClick: () => {
              pause();
              setTimeline((t) => insertFreeze(t, playhead));
            },
            disabled: !canFreeze(timeline, playhead),
          },
          mirrorX: transformSelection((t) => mirror(t, "x")),
          mirrorY: transformSelection((t) => mirror(t, "y")),
          rotate: transformSelection(rotateRight),
        }
      : undefined,
    reverse: selection && {
      onClick: () => reverse.toggle(selection),
      active: reverse.isActive(selection),
      // 素材遺失時不能產生倒放檔，但是可以恢復正常
      disabled:
        !canReverse(selection) ||
        (isVideo && !reverse.isActive(selection) && (!selectedAsset || selectedAsset.missing !== undefined)),
    },
  };

  return (
    <>
      {/* 有東西蓋住時不能操作，用 Tab 也選不到 */}
      <div
        className="app"
        inert={blocked}
        style={{
          gridTemplateColumns: `${libraryWidth}px 1fr`,
          gridTemplateRows: `auto 1fr ${editorHeight}px`,
        }}
      >
        <ProjectBar
          name={project.name}
          hasFile={project.hasFile}
          onSave={saveProject}
          onOpen={openProject}
          onSaveAs={project.saveAs}
          onReveal={project.reveal}
          onRename={project.rename}
          canExport={timelineDuration(timeline) > 0}
          onExport={exporting.open}
        />
        <section className="panel library" aria-label="素材庫">
          <Library
            group={libraryGroup}
            onGroupChange={setLibraryGroup}
            media={{ assets, onImport: importAssets, onAssetPointerDown: dragAsset }}
            color={{
              clip: isVideo ? selection : undefined,
              onDrag: (clipId, changes) => draft.drag((t) => adjustColor(t, clipId, changes)),
              onRelease: draft.release,
              lut,
              onReset: (clipId) => setTimeline((t) => resetColor(t, clipId)),
            }}
            mask={{ clip: isVideo ? selection : undefined, source: selectedAsset, onEdit: setTimeline, draft }}
          />
          <div
            className="splitter splitter-vertical"
            role="separator"
            aria-orientation="vertical"
            onPointerDown={startLibraryResize}
          />
        </section>
        <section className="panel preview" aria-label="預覽區">
          <Preview
            snapshot={previewSnapshot}
            playhead={playhead}
            editing={{ timeline: drafted, sizeOf, maskMode: libraryGroup === "mask", onEdit: setTimeline, draft }}
            crop={crop.editor}
            playing={playback.playing}
            fullscreen={fullscreen}
            onToggleFullscreen={toggleFullscreen}
            onTogglePlay={togglePlay}
            onSkip={skip}
            volume={volume}
            onVolumeChange={setVolume}
          />
        </section>
        <section className="panel editor" aria-label="編輯區">
          <Editor
            key={openCount}
            ref={editorRef}
            toolbar={toolbar}
            timeline={timeline}
            assets={assetMap}
            playhead={playhead}
            onPlayheadChange={seek}
            playing={playback.playing}
            skipCount={playback.skipCount}
            pxPerSecond={pxPerSecond}
            onZoom={setPxPerSecond}
            onEdit={setTimeline}
            onClipPointerDown={dragClip}
          />
          <div
            className="splitter splitter-horizontal"
            role="separator"
            aria-orientation="horizontal"
            onPointerDown={startEditorResize}
          />
        </section>
        {ghost && (
          <div
            className="drag-ghost"
            style={{ left: ghost.x, top: ghost.y - ghost.height / 2, width: ghost.width, height: ghost.height }}
          >
            {ghost.label}
          </div>
        )}
      </div>
      {exporting.dialogs}
      {reverse.dialog}
      {project.opening && <div className="dialog-backdrop">開啟專案中…</div>}
      {toast && <Toast message={toast} onDone={clearToast} />}
      {project.answerUnsaved && <UnsavedDialog name={project.name} onAnswer={project.answerUnsaved} />}
      {alertMessage && <AlertDialog message={alertMessage} onClose={closeAlert} />}
    </>
  );
}

export default App;
