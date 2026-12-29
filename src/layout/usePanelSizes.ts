import { useEffect, useState } from "react";
import { PanelSizes, parsePanelSizes, serializePanelSizes } from "./panelSizes";

const STORAGE_KEY = "panel-sizes";

/** 面板大小，存在本機。每次改變時就儲存，不等到關閉程式。 */
export function usePanelSizes() {
  const [sizes, setSizes] = useState<PanelSizes>(() => parsePanelSizes(localStorage.getItem(STORAGE_KEY)));
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, serializePanelSizes(sizes));
  }, [sizes]);
  return [sizes, setSizes] as const;
}
