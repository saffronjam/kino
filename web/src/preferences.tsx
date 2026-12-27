import { useEffect, useRef, useState } from 'react'
import { Save, X } from 'lucide-react'
import { Dropdown } from './dropdown'
import { CaptionPreview } from './captions'
import { defaultPreferences, qualities, type Preferences } from './settings'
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
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, set] = useState(value)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  function pick(key: keyof Preferences, label: string, options: string[]) {
    return (
      <div className="pref-field">
        {label}
        <Dropdown
          label={label}
          value={String(draft[key])}
          options={options}
          onChange={(v) => set({ ...draft, [key]: v })}
        />
      </div>
    )
  }
  function swatch(key: 'color' | 'background', label: string) {
    return (
      <label className="pref-field">
        {label}
        <span className="swatch">
          <input
            aria-label={label}
            type="color"
            value={draft[key]}
            onChange={(e) => set({ ...draft, [key]: e.target.value })}
          />
          {draft[key].toUpperCase()}
        </span>
      </label>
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
              {pick('quality', 'Playback quality', qualities)}
              {pick('subtitles', 'Preferred subtitles', ['Off', 'English', 'Swedish'])}
            </div>
            <h3>Subtitle appearance</h3>
            <div className="pref-grid">
              {pick('font', 'Font', ['Sans serif', 'Serif', 'Monospace'])}
              {pick('size', 'Size', ['Small', 'Medium', 'Large', 'Extra large'])}
              {pick('weight', 'Weight', ['Regular', 'Medium', 'Bold'])}
              {pick('edge', 'Text effect', ['None', 'Shadow', 'Outline'])}
              {swatch('color', 'Text color')}
              {swatch('background', 'Background')}
            </div>
            {slider('opacity', 'Background opacity', 0, 100)}
            {slider('position', 'Bottom offset', 5, 40)}
            <div className="overlap-picker">
              {pick('overlap', 'Overlapping subtitles', ['Stack both', 'Trim brief overlaps', 'Newest only'])}
            </div>
          </div>
          <CaptionPreview cover={cover} prefs={draft} />
        </div>
        <div className="preference-foot">
          <button className="reset-prefs" onClick={() => set(defaultPreferences)}>
            Reset defaults
          </button>
          <button onClick={close}>Cancel</button>
          <button
            className="button primary"
            onClick={() => {
              save(draft)
              close()
            }}
          >
            <Save size={16} /> Save preferences
          </button>
        </div>
      </div>
    </dialog>
  )
}
