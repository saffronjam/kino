import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Check, ChevronDown } from 'lucide-react'

type Props = {
  label: string
  value: string
  options: string[]
  onChange: (value: string) => void
  renderOption?: (option: string) => ReactNode
  icon?: ReactNode
  openOnArrow?: boolean
}

export function Dropdown({ label, value, options, onChange, icon, renderOption, openOnArrow = true }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const [open, setOpen] = useState(false)
  const [index, highlight] = useState(0)
  const typed = useRef({ word: '', time: 0 })
  const width = useRef(0)
  useLayoutEffect(() => {
    const node = box.current!
    // Measure the last painted width, including any interrupted transition.
    // Leave sizing to CSS on mount, resize and in fixed-width form fields.
    const from = width.current
    const to = node.getBoundingClientRect().width
    const animation =
      from && to && Math.abs(from - to) >= 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches
        ? node.animate([{ width: from + 'px' }, { width: to + 'px' }], {
            duration: 230,
            easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)',
          })
        : undefined
    const observer = new ResizeObserver(([entry]) => {
      width.current = entry.contentRect.width
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      animation?.cancel()
    }
  }, [value])
  useEffect(() => {
    if (!open) return
    const dismiss = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])
  useEffect(() => {
    if (open) list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [open, index])
  function choose(i: number) {
    onChange(options[i])
    setOpen(false)
    trigger.current?.focus()
  }
  function toggle() {
    highlight(Math.max(options.indexOf(value), 0))
    setOpen(!open)
  }
  function key(e: KeyboardEvent) {
    const n = options.length
    if (e.key === 'Escape' && open) setOpen(false)
    else if (!open && openOnArrow && ['ArrowDown', 'ArrowUp'].includes(e.key)) toggle()
    else if (!open) return
    else if (e.key === 'ArrowDown') highlight((index + 1) % n)
    else if (e.key === 'ArrowUp') highlight((index + n - 1) % n)
    else if (e.key === 'Home') highlight(0)
    else if (e.key === 'End') highlight(n - 1)
    else if (e.key === 'Enter' || e.key === ' ') choose(index)
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      const now = performance.now()
      const word = (now - typed.current.time < 600 ? typed.current.word : '') + e.key.toLowerCase()
      typed.current = { word, time: now }
      const i = options.findIndex((item) => item.toLowerCase().startsWith(word))
      if (i >= 0) highlight(i)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div ref={box} className="dropdown">
      <button
        ref={trigger}
        type="button"
        className="choice"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-activedescendant={open ? id + '-' + index : undefined}
        onClick={toggle}
        onKeyDown={key}
        onBlur={() => setOpen(false)}
      >
        {icon}
        <span>{renderOption ? renderOption(value) : value}</span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div
          className="choices"
          id={id}
          role="listbox"
          aria-label={label}
          ref={list}
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((option, i) => (
            <div
              key={option}
              id={id + '-' + i}
              role="option"
              aria-selected={value === option}
              className={index === i ? 'highlighted' : ''}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse') highlight(i)
              }}
              onClick={() => choose(i)}
            >
              {renderOption ? renderOption(option) : option}
              {option === value && <Check size={16} />}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
