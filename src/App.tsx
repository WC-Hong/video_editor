import { useCallback, useEffect, useMemo, useState } from "react";
import { Editor } from "./editor/Editor";
import { DEFAULT_PX_PER_SECOND, locateTimelinePoint } from "./editor/layout";
import { Clip, createTimeline, moveClip, moveClipToNewTrack, placeClip } from "./editor/timeline";
import { clampEditorHeight, clampLibraryWidth } from "./layout/panelSizes";
import { useSplitterDrag } from "./layout/useSplitterDrag";
import { Asset, loadAssets } from "./library/asset";
import { Library } from "./library/Library";
import { Preview } from "./preview/Preview";
import { startPointerDrag } from "./ui/pointerDrag";
import { Toast } from "./ui/Toast";
import "./App.css";

const INITIAL_LIBRARY_WIDTH = 480;
const INITIAL_EDITOR_HEIGHT = 320;

/** 拖動中跟著滑鼠的片段外框 */
interface DragGhost {
  x: number;
  y: number;
  width: number;
  label: string;
}

function App() {
  const [libraryWidth, setLibraryWidth] = useState(() =>
    clampLibraryWidth(INITIAL_LIBRARY_WIDTH, window.innerWidth),
  );
  const [editorHeight, setEditorHeight] = useState(() =>
    clampEditorHeight(INITIAL_EDITOR_HEIGHT, window.innerHeight),
  );
  const [assets, setAssets] = useState<Asset[]>([]);
  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const [toast, setToast] = useState<string | null>(null);
  const [timeline, setTimeline] = useState(createTimeline);
  const [playhead, setPlayhead] = useState(0);
  const [pxPerSecond] = useState(DEFAULT_PX_PER_SECOND);
  const [ghost, setGhost] = useState<DragGhost | null>(null);

  // 視窗縮小時，面板大小也要回到允許的範圍內。
  useEffect(() => {
    const onResize = () => {
      setLibraryWidth((w) => clampLibraryWidth(w, window.innerWidth));
      setEditorHeight((h) => clampEditorHeight(h, window.innerHeight));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 不顯示 WebView 預設的右鍵選單
  useEffect(() => {
    const prevent = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", prevent);
    return () => window.removeEventListener("contextmenu", prevent);
  }, []);

  const startLibraryResize = useSplitterDrag(
    useCallback((e: PointerEvent) => {
      setLibraryWidth(clampLibraryWidth(e.clientX, window.innerWidth));
    }, []),
  );
  const startEditorResize = useSplitterDrag(
    useCallback((e: PointerEvent) => {
      setEditorHeight(clampEditorHeight(window.innerHeight - e.clientY, window.innerHeight));
    }, []),
  );

  const importAssets = useCallback(async (paths: string[]) => {
    const { loaded, skipped } = await loadAssets(paths);
    setAssets((prev) => [...prev, ...loaded]);
    if (skipped.length > 0) setToast(`已略過不支援的檔案：${skipped.join("、")}`);
  }, []);
  const clearToast = useCallback(() => setToast(null), []);

  // 把素材從素材庫拖到軌道上：放在滑鼠所在的軌道和時間點
  const dragAsset = (asset: Asset, e: React.PointerEvent) => {
    const width = asset.duration * pxPerSecond;
    const follow = (ev: PointerEvent) => setGhost({ x: ev.clientX, y: ev.clientY, width, label: asset.name });
    startPointerDrag(e, {
      onStart: follow,
      onMove: follow,
      onEnd: (ev, dragged) => {
        setGhost(null);
        if (!dragged) return;
        const point = locateTimelinePoint(ev.clientX, ev.clientY, pxPerSecond);
        if (point?.kind === "track") {
          setTimeline((t) => placeClip(t, asset, point.trackId, point.time));
        }
      },
    });
  };

  // 拖動軌道上的片段：左右改變時間，上下換軌道，拖到時間尺上則新增一條軌道
  const dragClip = (clip: Clip, e: React.PointerEvent) => {
    const grabOffsetPx = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const width = clip.duration * pxPerSecond;
    const label = assetMap.get(clip.assetId)?.name ?? "";
    const follow = (ev: PointerEvent) => setGhost({ x: ev.clientX - grabOffsetPx, y: ev.clientY, width, label });
    startPointerDrag(e, {
      onStart: follow,
      onMove: follow,
      onEnd: (ev, dragged) => {
        setGhost(null);
        if (!dragged) return;
        const point = locateTimelinePoint(ev.clientX, ev.clientY, pxPerSecond);
        if (!point) return;
        // 片段的起點 = 滑鼠的時間點 - 按下時滑鼠離片段左邊緣的距離
        const time = Math.max(0, point.time - grabOffsetPx / pxPerSecond);
        if (point.kind === "track") {
          setTimeline((t) => moveClip(t, clip.id, point.trackId, time));
        } else {
          setTimeline((t) => moveClipToNewTrack(t, clip.id, time));
        }
      },
    });
  };

  return (
    <div
      className="app"
      style={{
        gridTemplateColumns: `${libraryWidth}px 1fr`,
        gridTemplateRows: `1fr ${editorHeight}px`,
      }}
    >
      <section className="panel library" aria-label="素材庫">
        <Library assets={assets} onImport={importAssets} onAssetPointerDown={dragAsset} />
        <div
          className="splitter splitter-vertical"
          role="separator"
          aria-orientation="vertical"
          onPointerDown={startLibraryResize}
        />
      </section>
      <section className="panel preview" aria-label="預覽區">
        <Preview timeline={timeline} assets={assetMap} playhead={playhead} />
      </section>
      <section className="panel editor" aria-label="編輯區">
        <Editor
          timeline={timeline}
          assets={assetMap}
          playhead={playhead}
          onPlayheadChange={setPlayhead}
          pxPerSecond={pxPerSecond}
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
        <div className="drag-ghost" style={{ left: ghost.x, top: ghost.y - 28, width: ghost.width }}>
          {ghost.label}
        </div>
      )}
      {toast && <Toast message={toast} onDone={clearToast} />}
    </div>
  );
}

export default App;
