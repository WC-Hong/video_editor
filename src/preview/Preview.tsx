import { useEffect, useRef, useState } from "react";
import { PlayerControls, PlayerControlsProps } from "./PlayerControls";
import { FrameRequester, TimelineSnapshot } from "./previewClient";
import { usePreviewArea } from "./usePreviewArea";
import { usePointerIdle } from "../ui/usePointerIdle";

interface Props extends PlayerControlsProps {
  snapshot: TimelineSnapshot;
  playhead: number;
}

/**
 * 顯示時間游標所在時間點的合成畫面。畫面由 Rust 直接畫在視窗上（ADR 0005），
 * 這裡只留出透明的部分，再把控制點疊在上面。
 */
export function Preview({ snapshot, playhead, ...controls }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const area = usePreviewArea(stageRef);
  const [requester] = useState(() => new FrameRequester());
  const { playing } = controls;

  useEffect(() => requester.setTimeline(snapshot), [requester, snapshot]);
  // 停止播放時也要重新要一次，才會恢復清晰
  useEffect(() => {
    if (area) requester.request({ time: playhead, playing, area: area.screen });
  }, [requester, snapshot, playhead, playing, area]);

  // 暫停時按鈕列一直顯示
  const idle = usePointerIdle(controls.fullscreen && controls.playing);
  const className = `preview-body${controls.fullscreen ? " fullscreen" : ""}${idle ? " idle" : ""}`;

  return (
    <div className={className}>
      <div ref={stageRef} className="preview-stage">
        {area && <div className="preview-canvas" style={area.css} />}
      </div>
      <PlayerControls {...controls} />
    </div>
  );
}
