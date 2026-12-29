import { useState } from 'react'
import { RotateCcw, Save, X } from 'lucide-react'
import { useModalDialog } from './dialog'
import { Dropdown } from './dropdown'
import { CaptionPreview } from './captions'
import { ColorPicker } from './color-picker'
import { defaultPreferences, preferenceChoices, type Preferences } from './settings'
export function PreferenceDialog({
  value,
  cover,
  save,
  close,
}: {
  value: Preferences
  cover?: string
  save: (v: Preferences) => void
  close: () => void
}) {
  const dialog = useModalDialog()
  const [draft, set] = useState(value)
  function pick(key: keyof typeof preferenceChoices, label: string) {
    return (
      <div className="pref-field">
        {label}
        <Dropdown
          label={label}
          value={String(draft[key])}
          options={preferenceChoices[key]}
          onChange={(v) => set({ ...draft, [key]: v })}
        />
      </div>
    )
  }
  function slider(key: 'position' | 'opacity', label: string, min: number, max: number) {
    return (
      <label className="pref-slider">
        {label}
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          value={draft[key]}
          onChange={(e) => set({ ...draft, [key]: Number(e.target.value) })}
        />
        <span>{draft[key]}%</span>
      </label>
    )
  }
  return (
    <dialog
      className="preferences"
      aria-labelledby="pref-title"
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.currentTarget === e.target) close()
      }}
    >
      <div>
        <div className="preference-head">
          <h2 id="pref-title">Preferences</h2>
          <button className="icon-btn" aria-label="Close preferences" onClick={close}>
            <X size={20} />
          </button>
        </div>
        <div className="pref-layout">
          <div className="pref-form">
            <div className="pref-grid">
              {pick('quality', 'Playback quality')}
              {pick('subtitles', 'Preferred subtitles')}
            </div>
            <h3>Subtitle appearance</h3>
            <div className="pref-grid">
              {pick('font', 'Font')}
              {pick('size', 'Size')}
              {pick('weight', 'Weight')}
              {pick('edge', 'Text effect')}
              <ColorPicker
                label="Text color"
                value={draft.color}
                onChange={(color) => set({ ...draft, color })}
              />
              <ColorPicker
                label="Background"
                value={draft.background}
                onChange={(background) => set({ ...draft, background })}
              />
            </div>
            {slider('opacity', 'Background opacity', 0, 100)}
            {slider('position', 'Bottom offset', 5, 40)}
            <div className="overlap-picker">{pick('overlap', 'Overlapping subtitles')}</div>
          </div>
          <CaptionPreview cover={cover} prefs={draft} />
        </div>
        <div className="preference-foot">
          <button className="reset-prefs" aria-label="Reset defaults" onClick={() => set(defaultPreferences)}>
            <RotateCcw size={19} />
            <span>Reset defaults</span>
          </button>
          <button onClick={close}>Cancel</button>
          <button
            className="button primary"
            aria-label="Save preferences"
            onClick={() => {
              save(draft)
              close()
            }}
          >
            <Save size={16} /> <span>Save preferences</span>
          </button>
        </div>
      </div>
    </dialog>
  )
}
