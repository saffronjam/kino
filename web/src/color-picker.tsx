import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { HexColorPicker } from 'react-colorful'
import './color-picker.css'

const presets = {
  White: '#ffffff',
  Silver: '#c4c8d1',
  Black: '#000000',
  Gold: '#ffc261',
  Coral: '#ff8984',
  Mint: '#78dbb0',
  Sky: '#88caff',
  Lavender: '#c0aaff',
}

type Props = { label: string; value: string; onChange: (value: string) => void }

export function ColorPicker({ label, value, onChange }: Props) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, show] = useState(false)
  const [hex, edit] = useState<string>()

  // The top layer escapes the scrolling form. Keep the preview visible beside or above it.
  useLayoutEffect(() => {
    if (!open) return
    const popup = panel.current!
    const button = trigger.current!
    const form = button.closest('.pref-form')!
    function position() {
      const field = button.parentElement!.getBoundingClientRect()
      const bounds = form.getBoundingClientRect()
      const x = field.left + popup.offsetWidth <= bounds.right ? field.left : field.right - popup.offsetWidth
      const above = field.top - popup.offsetHeight - 8
      const below = field.bottom + 8
      const bottom = Math.min(innerHeight - 10, bounds.bottom - 8) - popup.offsetHeight
      const y = above >= Math.max(10, bounds.top) ? Math.min(above, bottom) : Math.min(bottom, below)
      popup.style.left = Math.max(10, Math.min(x, innerWidth - popup.offsetWidth - 10)) + 'px'
      popup.style.top = Math.max(10, y) + 'px'
    }
    position()
    popup.querySelector<HTMLElement>('[role=slider]')?.focus({ preventScroll: true })
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
    }
  }, [open])

  function finish() {
    panel.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
  }

  return (
    <div className="pref-field">
      {label}
      <button
        type="button"
        ref={trigger}
        className="swatch"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={id}
      >
        <span className="color-dot" style={{ backgroundColor: value }} />
        {value.toUpperCase()}
        <ChevronDown size={16} />
      </button>
      <div
        id={id}
        ref={panel}
        className="color-panel"
        role="dialog"
        aria-label={label + ' picker'}
        popover="auto"
        onToggle={(e) => {
          show(e.newState === 'open')
          edit(undefined)
        }}
        onBlur={(e) => {
          if (
            e.relatedTarget &&
            !e.currentTarget.contains(e.relatedTarget) &&
            e.relatedTarget !== trigger.current
          )
            e.currentTarget.hidePopover()
        }}
      >
        {open && (
          <>
            <HexColorPicker color={value} onChange={onChange} />
            <div className="color-presets">
              {Object.entries(presets).map(([name, color]) => (
                <button
                  type="button"
                  key={name}
                  aria-label={name}
                  aria-pressed={value.toLowerCase() === color}
                  style={{ backgroundColor: color }}
                  onClick={() => onChange(color)}
                />
              ))}
            </div>
            <div className="color-entry">
              <label>
                <span className="color-dot" style={{ backgroundColor: value }} />
                #
                <input
                  aria-label="Hex color"
                  autoComplete="off"
                  spellCheck={false}
                  value={hex ?? value.slice(1)}
                  onFocus={(event) => event.target.select()}
                  onChange={(event) => {
                    const digits = event.target.value.trim().replace(/^#/, '')
                    if (!/^[\da-f]{0,6}$/i.test(digits)) return
                    edit(digits)
                    if (digits.length === 6) onChange('#' + digits)
                  }}
                  onBlur={() => {
                    if (hex?.length === 3) onChange('#' + [...hex].map((c) => c + c).join(''))
                    edit(undefined)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      e.currentTarget.blur()
                      finish()
                    }
                  }}
                />
              </label>
              <button type="button" className="button primary" onClick={finish}>
                <Check size={16} /> Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
