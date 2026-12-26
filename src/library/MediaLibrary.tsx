import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { Asset, formatDuration } from "./asset";

const VIDEO_EXTENSIONS = ["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "flv", "mpg", "mpeg", "ts", "mts", "m2ts", "3gp"];

export interface MediaLibraryProps {
  assets: Asset[];
  onImport: (paths: string[]) => void;
  /** 在素材卡片上按下滑鼠，可能開始把素材拖到軌道上 */
  onAssetPointerDown?: (asset: Asset, e: React.PointerEvent) => void;
}

/** 媒體庫：素材庫的子群組，存放使用者匯入的檔案。 */
export function MediaLibrary({ assets, onImport, onAssetPointerDown }: MediaLibraryProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [dropHover, setDropHover] = useState(false);
  const onImportRef = useRef(onImport);
  onImportRef.current = onImport;

  // 從 Windows 檔案總管拖進來的檔案（Tauri 的 drag-drop 事件給的是實體像素座標）
  useEffect(() => {
    const inside = (pos: { x: number; y: number }) => {
      const rect = panelRef.current?.getBoundingClientRect();
      if (!rect) return false;
      const x = pos.x / window.devicePixelRatio;
      const y = pos.y / window.devicePixelRatio;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "over" || payload.type === "enter") {
        setDropHover(inside(payload.position));
      } else if (payload.type === "drop") {
        setDropHover(false);
        if (inside(payload.position) && payload.paths.length > 0) onImportRef.current(payload.paths);
      } else {
        setDropHover(false);
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  const pickFiles = async () => {
    const picked = await open({
      multiple: true,
      directory: false,
      filters: [
        { name: "影片", extensions: VIDEO_EXTENSIONS },
        { name: "所有檔案", extensions: ["*"] },
      ],
    });
    if (picked && picked.length > 0) onImport(picked);
  };

  return (
    <div ref={panelRef} className={`media-library${dropHover ? " drop-hover" : ""}`}>
      <div className="library-toolbar">
        <button
          type="button"
          className="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={pickFiles}
        >
          ＋ 新增素材
        </button>
      </div>
      <div className="asset-grid">
        {assets.map((asset) => (
          <div
            key={asset.id}
            className="asset-card"
            title={asset.path}
            onPointerDown={(e) => onAssetPointerDown?.(asset, e)}
          >
            <div className="asset-thumb">
              {asset.missing ? (
                <span className="asset-missing">遺失</span>
              ) : (
                <img src={asset.thumbnail} alt="" draggable={false} />
              )}
              <span className="asset-duration">{formatDuration(asset.duration)}</span>
            </div>
            <div className="asset-name">{asset.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
