import { Modal } from "../ui/Modal";
import {
  AUDIO_CODECS,
  CONTAINERS,
  ExportSettings,
  FPS_OPTIONS,
  QUALITIES,
  RESOLUTIONS,
  VIDEO_CODECS,
  optionOf,
  qualityIssue,
} from "./exportSettings";
import { Warning } from "./exportWarnings";

interface Props {
  settings: ExportSettings;
  path: string;
  warnings: Warning[];
  onConfirm: () => void;
  onCancel: () => void;
}

/** 匯出確認窗口：開始匯出之前，列出所有設定和需要注意的事。 */
export function ExportConfirmDialog({ settings, path, warnings, onConfirm, onCancel }: Props) {
  const rows = [
    ["解析度", optionOf(RESOLUTIONS, settings.resolution).label],
    ["影片品質", qualityIssue(settings) === null ? optionOf(QUALITIES, settings.quality).label : "無損"],
    ["影片編碼", optionOf(VIDEO_CODECS, settings.videoCodec).label],
    ["輸出格式", optionOf(CONTAINERS, settings.container).label],
    ["FPS", optionOf(FPS_OPTIONS, settings.fps).label],
    ["聲音格式", optionOf(AUDIO_CODECS, settings.audioCodec).label],
    ["檔案位置", path],
  ];
  return (
    <Modal title="匯出確認" onClose={onCancel}>
      <dl className="export-summary">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {warnings.map(({ message, items }) => (
        <div key={message} className="export-warning">
          ⚠ {message}
          {items.length > 0 && (
            <ul>
              {items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <div className="dialog-buttons">
        <button type="button" className="button primary-button" autoFocus onClick={onConfirm}>
          確認
        </button>
        <button type="button" className="button" onClick={onCancel}>
          取消
        </button>
      </div>
    </Modal>
  );
}
