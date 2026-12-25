import { useCallback, useEffect, useRef, useState } from "react";

/** 播放時時間游標的推進頻率 */
const FPS = 30;

/**
 * 播放/暫停。播放時依實際經過的時間以 30fps 推進時間游標：時間游標只看時鐘，
 * 預覽畫面來不及產生時由 FrameRequester 跳幀，時間游標不會變慢。
 * 到達 end（所有軌道最後一個片段的結尾）時自動停止，停在結尾。
 */
export function usePlayback(playhead: number, setPlayhead: (time: number) => void, end: number) {
  const [playing, setPlaying] = useState(false);
  const latest = useRef({ playhead, end, setPlayhead });
  latest.current = { playhead, end, setPlayhead };

  useEffect(() => {
    if (!playing) return;
    const { playhead: from, end: initialEnd } = latest.current;
    // 已經在結尾時從頭播放
    const startTime = from >= initialEnd ? 0 : from;
    const startWall = performance.now();
    let lastFrame = -1;
    let raf = 0;

    const tick = (now: number) => {
      const { end, setPlayhead } = latest.current;
      const frame = Math.floor(((now - startWall) / 1000) * FPS);
      const time = startTime + frame / FPS;
      if (time >= end) {
        setPlayhead(end);
        setPlaying(false);
        return;
      }
      if (frame !== lastFrame) {
        lastFrame = frame;
        setPlayhead(time);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const toggle = useCallback(() => {
    setPlaying((p) => !p && latest.current.end > 0);
  }, []);
  const pause = useCallback(() => setPlaying(false), []);

  return { playing, toggle, pause };
}
