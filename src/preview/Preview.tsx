import { useEffect, useMemo, useRef, useState } from "react";
import { Timeline } from "../editor/timeline";
import { Asset } from "../library/asset";
import { PlayerControls } from "./PlayerControls";
import { FrameRequester, toSnapshot } from "./previewClient";

/** 預覽畫面固定 1280×720（720p），要和 Rust 的 compose.rs 一致 */
const FRAME_WIDTH = 1280;
const FRAME_HEIGHT = 720;

interface Props {
  timeline: Timeline;
  assets: Map<string, Asset>;
  playhead: number;
  playing: boolean;
  onTogglePlay: () => void;
}

/** 顯示時間游標所在時間點的合成畫面（由 Rust 合成，ADR 0001）。 */
export function Preview({ timeline, assets, playhead, playing, onTogglePlay }: Props) {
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

  // 只有軌道和片段改變時才需要更新快照（選取、剪貼簿改變時不用）
  const snapshot = useMemo(() => toSnapshot(timeline, assets), [timeline.tracks, assets]);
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
      <PlayerControls playing={playing} onTogglePlay={onTogglePlay} />
    </div>
  );
}
