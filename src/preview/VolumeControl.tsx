import { ControlButton } from "./ControlButton";
import { MAX_LEVEL, VolumeState, audibleLevel, setLevel, toggleMute } from "./volume";

interface Props {
  volume: VolumeState;
  onChange: (update: (volume: VolumeState) => VolumeState) => void;
}

/** 音量控制器：喇叭、音量數字和音量條。 */
export function VolumeControl({ volume, onChange }: Props) {
  const level = audibleLevel(volume);
  return (
    <div className="volume-control">
      <ControlButton label={level === 0 ? "取消靜音" : "靜音"} onClick={() => onChange(toggleMute)}>
        <SpeakerIcon muted={level === 0} />
      </ControlButton>
      <span className="volume-level">{level}</span>
      <input
        type="range"
        className="volume-slider"
        aria-label="音量"
        min={0}
        max={MAX_LEVEL}
        value={level}
        tabIndex={-1}
        onChange={(e) => {
          const next = Number(e.target.value);
          onChange((v) => setLevel(v, next));
        }}
        // 拖完就放掉焦點，方向鍵等按鍵才不會改到音量
        onPointerUp={(e) => e.currentTarget.blur()}
      />
    </div>
  );
}

function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M1.5 5.5h3L8.5 2v12l-4-3.5h-3z" />
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        d="M10.5 5.8a3 3 0 0 1 0 4.4M12.3 4a5.6 5.6 0 0 1 0 8"
      />
      {muted && <path stroke="#ff4d42" strokeWidth="1.8" strokeLinecap="round" d="M2 2l12 12" />}
    </svg>
  );
}
