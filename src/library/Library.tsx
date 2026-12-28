import { ReactNode, useRef, useState } from "react";
import { ColorPanel, ColorPanelProps } from "../color/ColorPanel";
import { MediaLibrary, MediaLibraryProps } from "./MediaLibrary";
import { useFileDrop } from "./useFileDrop";

interface Props {
  media: MediaLibraryProps;
  color: ColorPanelProps;
}

/** 素材庫：左邊是子群組的 tab，右邊是選取的子群組的內容。 */
export function Library({ media, color }: Props) {
  const [group, setGroup] = useState<"media" | "color">("media");
  const ref = useRef<HTMLDivElement>(null);
  // 不管在哪個子群組都可以拖進來，再切換到媒體庫顯示匯入的素材
  const dropHover = useFileDrop(ref, (paths) => {
    setGroup("media");
    media.onImport(paths);
  });
  return (
    <div ref={ref} className={`library-body${dropHover ? " drop-hover" : ""}`}>
      <div className="library-tabs" role="tablist" aria-label="素材庫" aria-orientation="vertical">
        <LibraryTab label="媒體庫" selected={group === "media"} onSelect={() => setGroup("media")}>
          <MediaLibraryIcon />
        </LibraryTab>
        <LibraryTab label="調整" selected={group === "color"} onSelect={() => setGroup("color")}>
          <ColorIcon />
        </LibraryTab>
      </div>
      <div className="library-group" role="tabpanel" aria-label={group === "media" ? "媒體庫" : "色彩調整"}>
        {group === "media" ? <MediaLibrary {...media} /> : <ColorPanel {...color} />}
      </div>
    </div>
  );
}

interface LibraryTabProps {
  label: string;
  selected: boolean;
  onSelect: () => void;
  /** 圖示 */
  children: ReactNode;
}

function LibraryTab({ label, selected, onSelect, children }: LibraryTabProps) {
  return (
    <button
      type="button"
      role="tab"
      className="library-tab"
      aria-selected={selected}
      // 不拿焦點，按空白鍵時才不會同時觸發按鈕
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSelect}
    >
      {children}
      <span>{label}</span>
    </button>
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

/** 3 條 bar，各有一個拉桿的握把 */
function ColorIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M3 6h18M3 12h18M3 18h18" />
      <g fill="currentColor">
        <circle cx="8" cy="6" r="2.6" />
        <circle cx="16" cy="12" r="2.6" />
        <circle cx="10" cy="18" r="2.6" />
      </g>
    </svg>
  );
}
