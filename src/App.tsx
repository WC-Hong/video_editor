import { useCallback, useEffect, useState } from "react";
import { clampEditorHeight, clampLibraryWidth } from "./layout/panelSizes";
import { useSplitterDrag } from "./layout/useSplitterDrag";
import "./App.css";

const INITIAL_LIBRARY_WIDTH = 480;
const INITIAL_EDITOR_HEIGHT = 320;

function App() {
  const [libraryWidth, setLibraryWidth] = useState(() =>
    clampLibraryWidth(INITIAL_LIBRARY_WIDTH, window.innerWidth),
  );
  const [editorHeight, setEditorHeight] = useState(() =>
    clampEditorHeight(INITIAL_EDITOR_HEIGHT, window.innerHeight),
  );

  // 視窗縮小時，面板大小也要回到允許的範圍內。
  useEffect(() => {
    const onResize = () => {
      setLibraryWidth((w) => clampLibraryWidth(w, window.innerWidth));
      setEditorHeight((h) => clampEditorHeight(h, window.innerHeight));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const startLibraryResize = useSplitterDrag(
    useCallback((e: PointerEvent) => {
      setLibraryWidth(clampLibraryWidth(e.clientX, window.innerWidth));
    }, []),
  );
  const startEditorResize = useSplitterDrag(
    useCallback((e: PointerEvent) => {
      setEditorHeight(clampEditorHeight(window.innerHeight - e.clientY, window.innerHeight));
    }, []),
  );

  return (
    <div
      className="app"
      style={{
        gridTemplateColumns: `${libraryWidth}px 1fr`,
        gridTemplateRows: `1fr ${editorHeight}px`,
      }}
    >
      <section className="panel library" aria-label="素材庫">
        <div
          className="splitter splitter-vertical"
          role="separator"
          aria-orientation="vertical"
          onPointerDown={startLibraryResize}
        />
      </section>
      <section className="panel preview" aria-label="預覽區" />
      <section className="panel editor" aria-label="編輯區">
        <div
          className="splitter splitter-horizontal"
          role="separator"
          aria-orientation="horizontal"
          onPointerDown={startEditorResize}
        />
      </section>
    </div>
  );
}

export default App;
