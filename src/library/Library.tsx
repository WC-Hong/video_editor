import { MediaLibrary, MediaLibraryProps } from "./MediaLibrary";

/** 素材庫：左邊是子群組的 tab，右邊是子群組的內容。目前只有媒體庫。 */
export function Library(props: MediaLibraryProps) {
  return (
    <div className="library-body">
      <div className="library-tabs" role="tablist" aria-label="素材庫" aria-orientation="vertical">
        <button
          type="button"
          role="tab"
          className="library-tab"
          aria-selected
          // 不拿焦點，按空白鍵時才不會同時觸發按鈕
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
        >
          <MediaLibraryIcon />
          <span>媒體庫</span>
        </button>
      </div>
      <div className="library-group" role="tabpanel" aria-label="媒體庫">
        <MediaLibrary {...props} />
      </div>
    </div>
  );
}

/** 膠捲，中間一個播放按鈕 */
function MediaLibraryIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="3" width="20" height="18" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      {/* 上下兩排齒孔 */}
      <path stroke="currentColor" strokeWidth="2" strokeDasharray="2 2" d="M5 6h15M5 18h15" />
      <path fill="currentColor" d="M9.5 8.5v7l6-3.5z" />
    </svg>
  );
}
