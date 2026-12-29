import { useEffect, useState } from "react";

const currentSize = () => ({ width: window.innerWidth, height: window.innerHeight });

/** 追蹤視窗內容區的大小 */
export function useWindowSize() {
  const [size, setSize] = useState(currentSize);
  useEffect(() => {
    const onResize = () => setSize(currentSize());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}
