import { ReactNode } from "react";

interface Props {
  playing: boolean;
  onTogglePlay: () => void;
}

/** 播放按鈕列：在影片下方，分成左、中、右三區，播放/暫停固定在正中間。 */
export function PlayerControls({ playing, onTogglePlay }: Props) {
  return (
    <div className="player-controls">
      <div className="player-controls-left" />
      <div className="player-controls-center">
        <ControlButton label={playing ? "暫停" : "播放"} shortcut="空白鍵" onClick={onTogglePlay}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </ControlButton>
      </div>
      <div className="player-controls-right" />
    </div>
  );
}

interface ControlButtonProps {
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: ReactNode;
}

function ControlButton({ label, shortcut, onClick, children }: ControlButtonProps) {
  return (
    <button
      type="button"
      className="control-button"
      title={shortcut ? `${label}（${shortcut}）` : label}
      aria-label={label}
      // 不拿焦點，按空白鍵時才不會同時觸發按鈕
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function PlayIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M4 2.5v11l9-5.5z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" />
    </svg>
  );
}
