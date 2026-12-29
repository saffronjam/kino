import { useEffect, useRef, useState } from 'react'
import { X, ChevronUp, ChevronDown, GripVertical, Check, Minus } from 'lucide-react'
import { Dropdown } from './dropdown'
import { Toggle } from './toggle'
import { CaptionPreview } from './captions'
import {
  defaultPreferences,
  qualities,
  defaultConfig,
  useSetting,
  type Preferences,
  type Encoder,
  encoderNames,
  move,
  normalizeConfig,
} from './settings'
import type { Machine } from './samples'

export function PreferenceDialog({
  value,
  save,
  close,
}: {
  value: Preferences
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
          <CaptionPreview prefs={draft} />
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
            Save preferences
          </button>
        </div>
      </div>
    </dialog>
  )
}

export function ServerSettings({ machine }: { machine: Machine }) {
  const [config, save] = useSetting('config.' + machine.name, defaultConfig, normalizeConfig)
  const dragged = useRef<number | null>(null)
  const [draft, set] = useState(config)
  const [saved, confirm] = useState(false)
  const changed = Object.keys(config).some(
    (k) => draft[k as keyof typeof config] !== config[k as keyof typeof config],
  )
  function reorder(from: number, to: number) {
    set({ ...draft, order: move(draft.order, from, to) })
    confirm(false)
  }
  function allow(id: Encoder) {
    const enabled = draft.enabled.includes(id)
      ? draft.enabled.filter((e) => e !== id)
      : [...draft.enabled, id]
    set({ ...draft, enabled })
    confirm(false)
  }
  const pick = (key: 'streams' | 'scan', label: string, note: string, options: string[]) => (
    <div className="setting">
      <div>
        {label}
        <small>{note}</small>
      </div>
      <Dropdown
        label={label}
        options={options}
        value={draft[key]}
        onChange={(v) => {
          confirm(false)
          set({ ...draft, [key]: v })
        }}
      />
    </div>
  )
  const toggle = (key: 'subtitles' | 'thumbnails', label: string, note: string) => (
    <div className="setting">
      <div>
        {label}
        <small>{note}</small>
      </div>
      <Toggle
        label={label}
        checked={draft[key]}
        onChange={() => {
          confirm(false)
          set({ ...draft, [key]: !draft[key] })
        }}
      />
    </div>
  )
  return (
    <div className="server-settings">
      <h2>Transcoding</h2>
      <p className="section-note">
        New streams try enabled encoders in order. Existing streams keep their encoder.
      </p>
      <div className="admin-box">
        <div className="encoder-row column-headings">
          <span>Priority</span>
          <span>Encoder</span>
          <span>Detection</span>
          <span>Enabled</span>
        </div>
        {draft.order.map((id, i) => {
          const available = id === 'CPU' || machine.hardware.includes(id)
          const name = encoderNames[id]
          return (
            <div
              className="encoder-row"
              key={id}
              onDragOver={(e) => {
                if (dragged.current !== null) e.preventDefault()
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragged.current !== null) reorder(dragged.current, i)
                dragged.current = null
              }}
            >
              <span className="priority">
                <span
                  draggable
                  role="img"
                  aria-label="Drag to reorder"
                  onDragStart={(e) => {
                    dragged.current = i
                    e.dataTransfer.setData('text/plain', id)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => {
                    dragged.current = null
                  }}
                >
                  <GripVertical size={17} />
                </span>
                {i + 1}
                <button aria-label={'Move ' + name + ' up'} disabled={!i} onClick={() => reorder(i, i - 1)}>
                  <ChevronUp size={17} />
                </button>
                <button
                  aria-label={'Move ' + name + ' down'}
                  disabled={i === draft.order.length - 1}
                  onClick={() => reorder(i, i + 1)}
                >
                  <ChevronDown size={17} />
                </button>
              </span>
              <strong>{name}</strong>
              <span className={available ? 'positive' : 'subtle'}>
                {available ? (
                  <>
                    <Check size={16} />
                    Available
                  </>
                ) : (
                  <>
                    <Minus size={16} />
                    No {id === 'QSV' ? 'Intel' : 'NVIDIA'} GPU detected
                  </>
                )}
              </span>
              <Toggle
                label={'Allow ' + name}
                disabled={!available}
                checked={available && draft.enabled.includes(id)}
                onChange={() => allow(id)}
              />
            </div>
          )
        })}
        {!draft.enabled.length && (
          <div className="encoder-note">
            New streams can only use direct play until you enable an encoder.
          </div>
        )}
        {pick('streams', 'Concurrent transcodes', 'Limit how many streams can encode at once.', [
          '1',
          '2',
          '3',
          '4',
          'Unlimited',
        ])}
      </div>
      <h2>Library</h2>
      <div className="admin-box">
        {pick('scan', 'Scan frequency', 'Check the media folders for new and changed files.', [
          'Every 15 minutes',
          'Every hour',
          'Every night',
          'Manual only',
        ])}
        {toggle('subtitles', 'Download subtitles', 'Look for missing subtitles with OpenSubtitles.')}
        {toggle(
          'thumbnails',
          'Generate seek previews',
          'FFmpeg samples a frame every 10 seconds for the seek bar. Turn off to show timestamps only.',
        )}
      </div>
      <div className="save-strip">
        <span role="status">
          {changed ? 'Unsaved changes' : saved ? 'Saved in this preview' : 'Applies to ' + machine.name}
        </span>
        {changed && (
          <button className="admin-button" onClick={() => set(config)}>
            Discard
          </button>
        )}
        <button
          className="admin-button save-action"
          disabled={!changed}
          onClick={() => {
            save(draft)
            confirm(true)
          }}
        >
          Save changes
        </button>
      </div>
    </div>
  )
}
