import { ReactNode } from "react";
import { Modal } from "../ui/Modal";
import { OptionSelect } from "./OptionSelect";
import { isValidFileName } from "./exportFile";
import {
  AUDIO_CODECS,
  CONTAINERS,
  ExportSettings,
  FPS_OPTIONS,
  QUALITIES,
  RESOLUTIONS,
  VIDEO_CODECS,
  audioCodecIssue,
  changeSettings,
  containerIssue,
  qualityIssue,
} from "./exportSettings";

/** 匯出窗口裡填寫的內容 */
export interface ExportForm {
  /** 檔案名稱，不含副檔名 */
  name: string;
  /** 匯出位置；還沒選擇時是 null */
  directory: string | null;
  settings: ExportSettings;
}

interface Props {
  form: ExportForm;
  onChange: (changes: Partial<ExportForm>) => void;
  onBrowse: () => void;
  onExport: () => void;
  onClose: () => void;
  /** 有別的窗口蓋在上面 */
  covered: boolean;
}

/** 匯出窗口：決定檔案、影片和聲音的匯出設定。 */
export function ExportDialog({ form, onChange, onBrowse, onExport, onClose, covered }: Props) {
  const { settings } = form;
  const validName = isValidFileName(form.name);
  const change = (changes: Partial<ExportSettings>) => onChange({ settings: changeSettings(settings, changes) });
  return (
    <Modal title="匯出" onClose={onClose} covered={covered}>
      <fieldset className="export-section">
        <legend>檔案</legend>
        <Field label="檔案名稱">
          <input
            type="text"
            className="text-input"
            aria-label="檔案名稱"
            aria-invalid={!validName}
            autoFocus
            spellCheck={false}
            value={form.name}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </Field>
        {!validName && (
          <p className="export-note">名稱不能是空的，也不能包含 \ / : * ? " &lt; &gt; | 或使用系統保留的名稱</p>
        )}
        <Field label="匯出位置">
          <span className="export-directory" title={form.directory ?? undefined}>
            {form.directory ?? "還沒選擇"}
          </span>
          <button type="button" className="button" onClick={onBrowse}>
            瀏覽...
          </button>
        </Field>
      </fieldset>
      <fieldset className="export-section">
        <legend>影片</legend>
        <Field label="解析度">
          <OptionSelect
            label="解析度"
            options={RESOLUTIONS}
            value={settings.resolution}
            onChange={(resolution) => change({ resolution })}
          />
        </Field>
        <Field label="影片品質">
          <OptionSelect
            label="影片品質"
            options={QUALITIES}
            value={settings.quality}
            onChange={(quality) => change({ quality })}
            disabledReason={qualityIssue(settings)}
          />
        </Field>
        <div className="export-field export-codecs" role="radiogroup" aria-label="影片編碼">
          <span className="export-label">影片編碼</span>
          <div>
            {VIDEO_CODECS.map(({ value, label, description }) => (
              <label key={value} className="export-codec">
                <input
                  type="radio"
                  name="video-codec"
                  checked={settings.videoCodec === value}
                  onChange={() => change({ videoCodec: value })}
                />
                <span>
                  <strong>{label}</strong>：{description}
                </span>
              </label>
            ))}
          </div>
        </div>
        <Field label="輸出格式">
          <OptionSelect
            label="輸出格式"
            options={CONTAINERS}
            value={settings.container}
            onChange={(container) => change({ container })}
            issue={(container) => containerIssue(container, settings)}
          />
        </Field>
        <Field label="FPS">
          <OptionSelect label="FPS" options={FPS_OPTIONS} value={settings.fps} onChange={(fps) => change({ fps })} />
        </Field>
      </fieldset>
      <fieldset className="export-section">
        <legend>聲音</legend>
        <Field label="聲音格式">
          <OptionSelect
            label="聲音格式"
            options={AUDIO_CODECS}
            value={settings.audioCodec}
            onChange={(audioCodec) => change({ audioCodec })}
            issue={(codec) => audioCodecIssue(codec, settings)}
          />
        </Field>
      </fieldset>
      <div className="dialog-buttons">
        <button
          type="button"
          className="button primary-button"
          disabled={!validName || form.directory === null}
          onClick={onExport}
        >
          匯出
        </button>
        <button type="button" className="button" onClick={onClose}>
          取消
        </button>
      </div>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="export-field">
      <span className="export-label">{label}</span>
      {children}
    </div>
  );
}
