import { useEffect, useRef, useState } from "react";
import { PlayerControls } from "./PlayerControls";
import { FrameRequester, TimelineSnapshot } from "./previewClient";
import { SkipDirection } from "./skip";

/** 預覽畫面固定 1280×720（720p），要和 Rust 的 compose.rs 一致 */
const FRAME_WIDTH = 1280;
const FRAME_HEIGHT = 720;

interface Props {
  snapshot: TimelineSnapshot;
  playhead: number;
  playing: boolean;
  onTogglePlay: () => void;
  onSkip: (direction: SkipDirection) => void;
}

/** 顯示時間游標所在時間點的合成畫面（由 Rust 合成，ADR 0001）。 */
export function Preview({ snapshot, playhead, playing, onTogglePlay, onSkip }: Props) {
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

  return (
    <div className="preview-body">
      <div className="preview-stage">
        <canvas ref={canvasRef} className="preview-canvas" width={FRAME_WIDTH} height={FRAME_HEIGHT} />
      </div>
      <PlayerControls playing={playing} onTogglePlay={onTogglePlay} onSkip={onSkip} />
    </div>
  );
}
