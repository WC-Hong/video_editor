import { useEffect } from "react";

const TOAST_DURATION_MS = 4000;

/** 短暫的提示，幾秒後自動消失。 */
export function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [message, onDone]);

  return (
    <div className="toast" role="status">
      {message}
    </div>
  );
}
