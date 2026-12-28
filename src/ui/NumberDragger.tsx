import { startPointerDrag } from "./pointerDrag";

interface Props {
  label: string;
  value: number;
  onDrag: (value: number) => void;
  onRelease: () => void;
}

/** 按住 Shift 時變化幾倍 */
const FAST = 10;

/** 數值右邊的菱形：按住往右拖增加，往左拖減少。 */
export function NumberDragger({ label, value, onDrag, onRelease }: Props) {
  const start = (e: React.PointerEvent) => {
    // 不讓輸入框留著焦點，拖動時才會看到數值改變
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    e.preventDefault();
    let last = e.clientX;
    let current = value;
    startPointerDrag(e, {
      onMove: (ev) => {
        // 拖到一半才按 Shift 時，已經拖過的部分不變
        current += (ev.clientX - last) * (ev.shiftKey ? FAST : 1);
        last = ev.clientX;
        onDrag(current);
      },
      onEnd: onRelease,
    });
  };
  return (
    <svg
      className="number-dragger"
      width="30"
      height="18"
      viewBox="0 0 30 18"
      role="slider"
      aria-label={`拖動調整${label}`}
      aria-valuenow={value}
      onPointerDown={start}
    >
      <title>左右拖動調整，按住 Shift 變化 10 倍</title>
      <path d="M6 5L2 9l4 4M24 5l4 4-4 4" />
      <path className="number-dragger-diamond" d="M15 3l6 6-6 6-6-6z" />
    </svg>
  );
}
