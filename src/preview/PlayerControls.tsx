import { ControlButton } from "./ControlButton";
import { SKIP_SECONDS, SkipDirection } from "./skip";
import { VolumeControl } from "./VolumeControl";
import { VolumeState } from "./volume";

export interface PlayerControlsProps {
  playing: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onTogglePlay: () => void;
  onSkip: (direction: SkipDirection) => void;
  volume: VolumeState;
  onVolumeChange: (update: (volume: VolumeState) => VolumeState) => void;
}

/** 播放按鈕列：在影片下方，分成左、中、右三區，播放/暫停固定在正中間。 */
export function PlayerControls({
  playing,
  fullscreen,
  onToggleFullscreen,
  onTogglePlay,
  onSkip,
  volume,
  onVolumeChange,
}: PlayerControlsProps) {
  return (
    <div className="player-controls">
      <div className="player-controls-left">
        <ControlButton
          label={fullscreen ? "離開全螢幕" : "全螢幕預覽"}
          shortcut={fullscreen ? "Esc" : undefined}
          onClick={onToggleFullscreen}
        >
          <FullscreenIcon exit={fullscreen} />
        </ControlButton>
      </div>
      <div className="player-controls-center">
        <ControlButton label={`倒轉 ${SKIP_SECONDS} 秒`} onClick={() => onSkip("backward")}>
          <SkipIcon direction="backward" />
        </ControlButton>
        <ControlButton label={playing ? "暫停" : "播放"} shortcut="空白鍵" onClick={onTogglePlay}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </ControlButton>
        <ControlButton label={`快轉 ${SKIP_SECONDS} 秒`} onClick={() => onSkip("forward")}>
          <SkipIcon direction="forward" />
        </ControlButton>
      </div>
      <div className="player-controls-right">
        <VolumeControl volume={volume} onChange={onVolumeChange} />
      </div>
    </div>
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

/** 繞一圈的箭頭，中間是秒數 */
function SkipIcon({ direction }: { direction: SkipDirection }) {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
      {/* 箭頭畫成倒轉的方向，快轉時左右翻轉 */}
      <g transform={direction === "forward" ? "matrix(-1 0 0 1 24 0)" : undefined}>
        <path fill="none" stroke="currentColor" strokeWidth="2" d="M12 5a8 8 0 1 1-8 8" />
        <path fill="currentColor" d="M12.5 0.8v8.4L6.5 5z" />
      </g>
      <text x="12" y="16.5" textAnchor="middle" fontSize="9" fontWeight="700" fill="currentColor">
        {SKIP_SECONDS}
      </text>
    </svg>
  );
}

/** 四個角：進入時朝外，離開時朝內 */
function FullscreenIcon({ exit }: { exit: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        d={exit ? "M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" : "M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"}
      />
    </svg>
  );
}
