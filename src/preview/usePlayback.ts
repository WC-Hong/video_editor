import { useCallback, useEffect, useRef, useState } from "react";
import { AudioPlayer } from "./audioPlayer";
import { TimelineSnapshot } from "./previewClient";
import { SkipDirection, skipTarget } from "./skip";
import { MAX_LEVEL } from "./volume";

/** 播放時時間游標的更新頻率 */
const FPS = 30;

interface Options {
  playhead: number;
  setPlayhead: (time: number) => void;
  /** 混音用的快照；換成不同的物件時會重新取得聲音 */
  snapshot: TimelineSnapshot;
  /** 所有軌道最後一個片段的結尾 */
  end: number;
  /** 聽到的音量 0~100 */
  level: number;
}

/**
 * 播放/暫停。播放時時間游標跟著聲音時鐘前進（ADR 0003），約每 1/30 秒更新一次；
 * 預覽畫面來不及產生時由 FrameRequester 跳幀，聲音和時間游標不會變慢。
 * 到達 end 時自動停止，停在結尾。
 */
export function usePlayback({ playhead, setPlayhead, snapshot, end, level }: Options) {
  const [playing, setPlaying] = useState(false);
  const [skipCount, setSkipCount] = useState(0);
  const [player] = useState(() => new AudioPlayer());
  const latest = useRef({ playhead, end, setPlayhead });
  latest.current = { playhead, end, setPlayhead };

  useEffect(() => {
    player.setTimeline(snapshot, latest.current.end);
  }, [player, snapshot]);

  useEffect(() => {
    player.setGain(level / MAX_LEVEL);
  }, [player, level]);

  useEffect(() => {
    if (!playing) return;
    const { playhead: from, end: initialEnd } = latest.current;
    // 已經在結尾時從頭播放
    player.play(from >= initialEnd ? 0 : from);
    let lastFrame = -1;
    let raf = 0;

    const tick = () => {
      const { end, setPlayhead } = latest.current;
      const time = player.position() ?? end;
      // 聲音的位置是整數個取樣點，和 end 可能有不到一個取樣點的差距
      if (time >= end - 1e-4) {
        setPlayhead(end);
        setPlaying(false);
        return;
      }
      const frame = Math.floor(time * FPS);
      if (frame !== lastFrame) {
        lastFrame = frame;
        setPlayhead(time);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      player.stop();
    };
  }, [player, playing]);

  const toggle = useCallback(() => {
    setPlaying((p) => !p && latest.current.end > 0);
  }, []);
  const pause = useCallback(() => setPlaying(false), []);
  /** 快轉/倒轉：播放中從新位置繼續播（到結尾就停止），暫停中維持暫停。 */
  const skip = useCallback(
    (direction: SkipDirection) => {
      const { playhead, end, setPlayhead } = latest.current;
      const target = skipTarget(playhead, direction, end);
      // 已經超過結尾時按快轉不動作；其他沒有移動的情況（例如在 0 倒轉）仍要讓時間游標保持可見
      if (direction === "forward" && playhead > end) return;
      setPlayhead(target);
      setSkipCount((n) => n + 1);
      if (target >= end) setPlaying(false);
      else player.jump(target);
    },
    [player],
  );

  return { playing, toggle, pause, skip, skipCount };
}
