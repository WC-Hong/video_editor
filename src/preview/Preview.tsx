import { useEffect, useRef, useState } from "react";
import { FRAME } from "../shape/shape";
import { usePointerIdle } from "../ui/usePointerIdle";
import { CropBar } from "./CropBar";
import { CropEditor } from "./CropEditor";
import { PlayerControls, PlayerControlsProps } from "./PlayerControls";
import { PreviewEditor, PreviewEditorProps } from "./PreviewEditor";
import { FrameRequester, TimelineSnapshot } from "./previewClient";
import { useCrop } from "./useCrop";
import { usePreviewArea } from "./usePreviewArea";

/** 影片四周至少留多少，控制點才不會被切掉 */
const STAGE_MARGIN = 12;

interface Props extends PlayerControlsProps {
  snapshot: TimelineSnapshot;
  playhead: number;
  editing: Omit<PreviewEditorProps, "playhead">;
  /** 正在裁切 */
  crop: ReturnType<typeof useCrop>["editor"];
}

/**
 * 顯示時間游標所在時間點的合成畫面。畫面由 Rust 直接畫在視窗上（ADR 0005），
 * 這裡只留出透明的部分，再把控制點疊在上面。
 */
export function Preview({ snapshot, playhead, editing, crop, ...controls }: Props) {
  const { playing, fullscreen } = controls;
  const stageRef = useRef<HTMLDivElement>(null);
  const area = usePreviewArea(stageRef, fullscreen ? 0 : STAGE_MARGIN);
  const [requester] = useState(() => new FrameRequester());

  useEffect(() => requester.setTimeline(snapshot), [requester, snapshot]);
  // 停止播放時也要重新要一次，才會恢復清晰
  const screen = area?.screen;
  useEffect(() => {
    if (screen) requester.request({ time: playhead, playing, area: screen });
  }, [requester, snapshot, playhead, playing, screen]);

  // 暫停時按鈕列一直顯示
  const idle = usePointerIdle(fullscreen && playing);
  const className = `preview-body${fullscreen ? " fullscreen" : ""}${idle ? " idle" : ""}`;

  const view = area?.view;
  const canvas = view && {
    left: view.center.x - (FRAME.width / 2) * view.unit,
    top: view.center.y - (FRAME.height / 2) * view.unit,
    width: FRAME.width * view.unit,
    height: FRAME.height * view.unit,
  };
  return (
    <div className={className}>
      {/* 一直留著位置，進出裁切時影片才不會跳動 */}
      {!fullscreen && <div className="crop-bar">{crop && <CropBar {...crop} />}</div>}
      <div ref={stageRef} className="preview-stage">
        {canvas && <div className="preview-canvas" style={canvas} />}
        {view && !fullscreen && (
          <PreviewEditor view={view} playhead={playhead} playing={playing} {...editing}>
            {crop && <CropEditor view={view} {...crop} />}
          </PreviewEditor>
        )}
      </div>
      <PlayerControls {...controls} />
    </div>
  );
}
