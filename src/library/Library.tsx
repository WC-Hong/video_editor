import { ReactNode, useRef } from "react";
import { ColorPanel, ColorPanelProps } from "../color/ColorPanel";
import { MaskPanel, MaskPanelProps } from "../mask/MaskPanel";
import { MediaLibrary, MediaLibraryProps } from "./MediaLibrary";
import { useFileDrop } from "./useFileDrop";

/** 素材庫的子群組 */
export type LibraryGroup = "media" | "color" | "mask";

const GROUP_NAMES: Record<LibraryGroup, string> = { media: "媒體庫", color: "色彩調整", mask: "遮罩" };

interface Props {
  group: LibraryGroup;
  onGroupChange: (group: LibraryGroup) => void;
  media: MediaLibraryProps;
  color: ColorPanelProps;
  mask: MaskPanelProps;
}

/** 素材庫：左邊是子群組的 tab，右邊是選取的子群組的內容。 */
export function Library({ group, onGroupChange: setGroup, media, color, mask }: Props) {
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
        <LibraryTab label="遮罩" selected={group === "mask"} onSelect={() => setGroup("mask")}>
          <MaskIcon />
        </LibraryTab>
      </div>
      <div className="library-group" role="tabpanel" aria-label={GROUP_NAMES[group]}>
        {group === "media" && <MediaLibrary {...media} />}
        {group === "color" && <ColorPanel {...color} />}
        {group === "mask" && <MaskPanel {...mask} />}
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

/** 長方形裡面有一個圓形 */
function MaskIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z"
      />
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
