import { Metadata } from '../shared/metadata'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  LogOut,
  RotateCcw,
  Save,
} from 'lucide-react'
import { ServerVersion } from '../src/brand'
import { CaptionPreview } from '../src/captions'
import { colorPresets, defaultPreferences, preferenceChoices, type Preferences } from '../src/settings'
import type { Profile } from './client'
import { move } from './navigation'
import type { Key } from './platforms/platform'
import './preferences.css'

const fields = {
  quality: 'Playback quality',
  subtitles: 'Preferred subtitles',
  font: 'Font',
  size: 'Size',
  weight: 'Weight',
  edge: 'Text effect',
  color: 'Text color',
  background: 'Background',
  opacity: 'Background opacity',
  position: 'Bottom offset',
  overlap: 'Overlapping subtitles',
}
type Field = keyof typeof fields
const colors = Object.entries(colorPresets)
const isColor = (field: Field) => field === 'color' || field === 'background'
const colorName = (value: string) =>
  colors.find(([, hex]) => hex === value.toLowerCase())?.[0] ?? value.toUpperCase()

// The options replace the left column. Keep remote input there until OK or
// Back, so a held direction cannot accidentally navigate away from the editor.
export function handlePicker(key: Key) {
  const panel = document.querySelector<HTMLElement>('.pref-picker')
  if (!panel) return false
  const slider = panel.querySelector<HTMLElement>('[role=slider]:focus')
  if (key === 'back') panel.querySelector('button')?.click()
  else if (slider && (key === 'left' || key === 'right')) {
    slider.dispatchEvent(new CustomEvent('adjust', { detail: key === 'left' ? -1 : 1 }))
  } else move(key, panel)
  return true
}

function Slider({
  label,
  value,
  min = 0,
  max,
  change,
  done,
}: {
  label: string
  value: number
  min?: number
  max: number
  change: (n: number) => void
  done: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const node = ref.current!
    const adjust = (e: Event) =>
      change(Math.max(min, Math.min(max, value + (e as CustomEvent<number>).detail)))
    node.addEventListener('adjust', adjust)
    return () => node.removeEventListener('adjust', adjust)
  })
  return (
    <button
      className="adjust"
      ref={ref}
      role="slider"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onClick={(event) => {
        if (!event.detail) return done()
        const bounds = event.currentTarget.querySelector('i')!.getBoundingClientRect()
        const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
        change(Math.round(min + fraction * (max - min)))
      }}
    >
      {label}
      <ChevronLeft />
      <i className="track">
        <span style={{ width: ((value - min) / (max - min)) * 100 + '%' }} />
      </i>
      <ChevronRight />
      <b>
        {value}
        {max !== 255 && '%'}
      </b>
    </button>
  )
}

type Options = { field: Field; value: string | number }
function Picker({
  selection: { field, value },
  change,
  close,
  selected,
}: {
  selection: Options
  change: (next: string | number) => void
  close: (next?: string | number) => void
  selected: string | number
}) {
  const hex = String(value)
  const confirmed = () => close(value)
  return (
    <div className="pref-picker">
      <button className="back" onClick={() => close()}>
        <ArrowLeft /> Back
      </button>
      <h2>{fields[field]}</h2>
      {isColor(field) || field === 'opacity' || field === 'position' ? (
        <>
          {isColor(field) ? (
            <>
              <div className="swatches">
                {colors.map(([name, code]) => (
                  <button
                    key={code}
                    aria-label={name}
                    aria-pressed={hex.toLowerCase() === code}
                    onClick={() => change(code)}
                  >
                    <i style={{ backgroundColor: code }} />
                    {name}
                  </button>
                ))}
              </div>
              {['Red', 'Green', 'Blue'].map((label, index) => {
                const offset = index * 2 + 1
                return (
                  <Slider
                    key={label}
                    label={label}
                    value={parseInt(hex.slice(offset, offset + 2), 16)}
                    max={255}
                    change={(n) =>
                      change(hex.slice(0, offset) + n.toString(16).padStart(2, '0') + hex.slice(offset + 2))
                    }
                    done={confirmed}
                  />
                )
              })}
            </>
          ) : (
            <Slider
              label={fields[field]}
              min={field === 'position' ? 5 : 0}
              max={field === 'position' ? 40 : 100}
              value={Number(value)}
              change={change}
              done={confirmed}
            />
          )}
          <button className="primary" onClick={confirmed}>
            <Check /> Done
          </button>
        </>
      ) : (
        preferenceChoices[field].map((choice) => (
          <button
            key={choice}
            aria-pressed={choice === selected}
            onFocus={() => change(choice)}
            onClick={() => close(choice)}
          >
            {choice}
            {choice === selected && <Check className="selected" />}
          </button>
        ))
      )}
    </div>
  )
}

type Props = {
  profile: Profile
  host: string
  prefs: Preferences
  save: (prefs: Preferences) => Promise<void>
  disconnect: () => void
}
export function Account({ profile, host, prefs, save, disconnect }: Props) {
  const [draft, setDraft] = useState<Preferences>()
  const [selection, select] = useState<Options>()
  const [status, report] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const opener = useRef<Field>(null)
  const field = selection?.field
  const values = draft ?? prefs
  const preview = selection ? { ...values, [selection.field]: selection.value } : values
  const busy = status === 'saving'
  useLayoutEffect(() => {
    if (field) {
      const picker = document.querySelector('.pref-picker')!
      const start =
        picker.querySelector<HTMLElement>('[aria-pressed=true], [role=slider]') ??
        picker.querySelector('button')
      start?.focus({ preventScroll: true })
    } else if (opener.current) {
      document.querySelector<HTMLElement>(`[data-pref="${opener.current}"]`)?.focus({ preventScroll: true })
      opener.current = null
    }
  }, [field])
  useEffect(() => {
    if (status === 'idle' || status === 'saving') return
    const id = setTimeout(() => report('idle'), 2400)
    return () => clearTimeout(id)
  }, [status])
  function pick(name: Field) {
    const value = values[name]
    return (
      <div className="tv-field">
        <span>{fields[name]}</span>
        <button
          data-pref={name}
          aria-label={fields[name]}
          onClick={() => {
            if (busy) return
            opener.current = name
            select({ field: name, value })
            report('idle')
          }}
        >
          {typeof value === 'number' ? (
            <>
              <i className="track">
                <span style={{ width: (name === 'opacity' ? value : ((value - 5) * 100) / 35) + '%' }} />
              </i>
              {value}%
            </>
          ) : isColor(name) ? (
            <>
              <i style={{ backgroundColor: value }} />
              {colorName(value)}
              <ChevronDown />
            </>
          ) : (
            <>
              {value}
              <ChevronDown />
            </>
          )}
        </button>
      </div>
    )
  }
  async function submit() {
    if (busy) return
    report('saving')
    try {
      await save(values)
      setDraft(undefined)
      report('saved')
    } catch {
      report('failed')
    }
  }
  return (
    <article aria-label="Preferences" className="tv-prefs" data-editing={!!selection}>
      <div className="pref-title">
        <span className="avatar">{profile.name[0]?.toUpperCase()}</span>
        <div>
          <strong>{profile.name}</strong>
          <small>
            <Metadata parts={[profile.device, host]} />
          </small>
        </div>
        <button disabled={!!selection} data-id="disconnect" onClick={disconnect}>
          <LogOut /> Disconnect TV
        </button>
      </div>
      <div className="pref-layout">
        {selection ? (
          <Picker
            selection={selection}
            selected={values[selection.field]}
            change={(value) => select({ ...selection, value })}
            close={(value) => {
              if (value !== undefined) setDraft({ ...values, [selection.field]: value })
              select(undefined)
            }}
          />
        ) : (
          <div className="tv-fields">
            {pick('quality')}
            {pick('subtitles')}
            <h2>Subtitle appearance</h2>
            {pick('font')}
            {pick('size')}
            {pick('weight')}
            {pick('edge')}
            {pick('color')}
            {pick('background')}
            {pick('opacity')}
            {pick('position')}
            {pick('overlap')}
          </div>
        )}
        <CaptionPreview prefs={preview} />
      </div>
      <div className="pref-actions" inert={!!selection}>
        <ServerVersion version={profile.serverVersion} />
        {profile.canSavePreferences && profile.localPreferences && (
          <small>Changes saved on this TV only</small>
        )}
        {draft && (
          <button
            onClick={() => {
              if (!busy) {
                setDraft(undefined)
                document.querySelector<HTMLElement>('[data-pref="quality"]')?.focus()
                report('idle')
              }
            }}
          >
            Cancel
          </button>
        )}
        <button
          className="reset"
          onClick={() => {
            if (!busy) {
              setDraft(defaultPreferences)
              report('idle')
            }
          }}
        >
          <RotateCcw /> Reset defaults
        </button>
        <button className="primary" aria-busy={busy} aria-live="polite" data-status={status} onClick={submit}>
          {busy ? (
            <>
              <span className="spinner" /> Saving…
            </>
          ) : status === 'saved' ? (
            <>
              <Check /> Saved
            </>
          ) : status === 'failed' ? (
            <>
              <CircleAlert /> Save failed
            </>
          ) : (
            <>
              <Save />
              {profile.canSavePreferences ? 'Save preferences' : 'Save on this TV'}
            </>
          )}
        </button>
      </div>
    </article>
  )
}
