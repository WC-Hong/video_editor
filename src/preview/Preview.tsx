import { useEffect, useRef, useState } from "react";
import { PlayerControls, PlayerControlsProps } from "./PlayerControls";
import { FrameRequester, TimelineSnapshot } from "./previewClient";
import { usePointerIdle } from "../ui/usePointerIdle";

/** 預覽畫面固定 1280×720（720p），要和 Rust 的 compose.rs 一致 */
const FRAME_WIDTH = 1280;
const FRAME_HEIGHT = 720;

interface Props extends PlayerControlsProps {
  snapshot: TimelineSnapshot;
  playhead: number;
}

/** 顯示時間游標所在時間點的合成畫面（由 Rust 合成，ADR 0001）。 */
export function Preview({ snapshot, playhead, ...controls }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [requester] = useState(
    () =>
      new FrameRequester((frame) => {
        canvasRef.current?.getContext("2d")?.drawImage(frame, 0, 0, FRAME_WIDTH, FRAME_HEIGHT);
        frame.close();
      }),
  );

  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;

  useEffect(() => {
    requester.setTimeline(snapshot);
    requester.request(playheadRef.current);
  }, [requester, snapshot]);

  useEffect(() => {
    requester.request(playhead);
  }, [requester, playhead]);

  // 暫停時按鈕列一直顯示
  const idle = usePointerIdle(controls.fullscreen && controls.playing);
  const className = `preview-body${controls.fullscreen ? " fullscreen" : ""}${idle ? " idle" : ""}`;

  return (
    <div className={className}>
      <div className="preview-stage">
        <canvas ref={canvasRef} className="preview-canvas" width={FRAME_WIDTH} height={FRAME_HEIGHT} />
      </div>
      <PlayerControls {...controls} />
    </div>
  );
}
