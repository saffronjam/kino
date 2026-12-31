import { useLayoutEffect, useRef, type ReactNode, type MouseEvent } from 'react'
import { CircleCheck, CircleMinus, EyeOff, Play, X } from 'lucide-react'
import type { Media } from '../src/api'
import { watchOptions, type WatchTarget } from '../src/catalog'
import type { ChangeProgress } from '../src/watch-menu'
import type { Key } from './platforms/platform'

type Watch = { item: WatchTarget; resume?: boolean }
type Tracks = { label: string; values: ReactNode[] }
export type Popup = { anchor: HTMLElement } & (Watch | Tracks)
export type OpenPopup = (popup: Popup) => void

export function actions(open: OpenPopup, item: WatchTarget, resume = false) {
  return (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault()
    open({ anchor: e.currentTarget, item, resume })
  }
}

export function popupKey(key: Key, close: () => void) {
  const panel = document.querySelector<HTMLElement>('.tv-popup')!
  const list = panel.querySelector('ul')
  const buttons = Array.from(panel.querySelectorAll('button'))
  const current = buttons.findIndex((b) => b === document.activeElement)
  if (key === 'back') close()
  else if (key === 'select') buttons[current]?.click()
  else if (key === 'up' || key === 'down') {
    const delta = key === 'up' ? -1 : 1
    if (list) list.scrollBy({ top: delta * 190, behavior: 'smooth' })
    else buttons[(current + delta + buttons.length) % buttons.length]?.focus({ preventScroll: true })
  }
}

export function ActionPopup({
  popup,
  close,
  play,
  change,
}: {
  popup: Popup
  close: () => void
  play: (m: Media) => void
  change: ChangeProgress
}) {
  const panel = useRef<HTMLDivElement>(null)
  const { anchor } = popup
  useLayoutEffect(() => {
    const node = panel.current!
    if ('item' in popup) {
      const r = anchor.getBoundingClientRect()
      const fit = (value: number, max: number) => Math.max(32, Math.min(value, max - 32)) + 'px'
      const top = r.bottom + 12
      node.style.left = fit(r.left, innerWidth - node.offsetWidth)
      node.style.top = fit(
        top + node.offsetHeight <= innerHeight - 32 ? top : r.top - node.offsetHeight - 12,
        innerHeight - node.offsetHeight,
      )
    }
    node.querySelector('button')?.focus({ preventScroll: true })
    return () => anchor.focus({ preventScroll: true })
  }, [popup, anchor])

  function menu({ item, resume }: Watch) {
    const { items, subject, canWatch, canUnwatch } = watchOptions(item)
    const apply = (action: Parameters<ChangeProgress>[1]) => {
      close()
      void change(
        items.map((m) => m.id),
        action,
      )
    }
    return (
      <>
        {!('episodes' in item) && (
          <button
            role="menuitem"
            onClick={() => {
              close()
              play(item)
            }}
          >
            <Play fill="currentColor" />
            Play
          </button>
        )}
        {resume && (
          <button role="menuitem" onClick={() => apply('dismiss')}>
            <CircleMinus />
            Remove from Continue watching
          </button>
        )}
        {canWatch && (
          <button role="menuitem" onClick={() => apply('watched')}>
            <CircleCheck />
            Mark{subject} as watched
          </button>
        )}
        {canUnwatch && (
          <button role="menuitem" onClick={() => apply('unwatched')}>
            <EyeOff />
            Mark{subject} as unwatched
          </button>
        )}
      </>
    )
  }
  return (
    <div
      className="action-layer"
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Tab') e.preventDefault()
      }}
    >
      {'item' in popup ? (
        <div className="tv-popup" role="menu" aria-label={popup.item.title} ref={panel}>
          {menu(popup)}
        </div>
      ) : (
        <div className="tv-popup track-popup" ref={panel} role="dialog" aria-modal aria-label={popup.label}>
          <h2>
            {popup.label}
            <button aria-label="Close" onClick={close}>
              <X />
            </button>
          </h2>
          <ul>
            {popup.values.map((value, i) => (
              <li key={i}>{value}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
