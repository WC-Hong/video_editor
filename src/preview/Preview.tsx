import { useEffect, useMemo, useRef, useState } from "react";
import { Timeline } from "../editor/timeline";
import { Asset } from "../library/asset";
import { FrameRequester, toSnapshot } from "./previewClient";

/** 合成規格固定 1920×1080 */
const FRAME_WIDTH = 1920;
const FRAME_HEIGHT = 1080;

interface Props {
  timeline: Timeline;
  assets: Map<string, Asset>;
  playhead: number;
}

/** 顯示時間游標所在時間點的合成畫面（由 Rust 合成，ADR 0001）。 */
export function Preview({ timeline, assets, playhead }: Props) {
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
    </div>
  );
}
