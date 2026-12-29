import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent } from 'react'
import { CircleCheck, CircleMinus, Ellipsis, EyeOff, Play } from 'lucide-react'
import { episode, type Media } from './api'
import type { Title } from './catalog'

export type ChangeProgress = (
  media: string[],
  action: 'dismiss' | 'watched' | 'unwatched',
  resume: boolean,
) => Promise<void>
type WatchTarget = Title | { title: string; episodes: Media[] }
type Selection = {
  item: WatchTarget
  resume: boolean
  trigger: HTMLElement
  x: number
  y: number
  held?: boolean
}

function targetName(item: WatchTarget) {
  return 'episodes' in item ? item.title : [item.title, episode(item)].filter(Boolean).join(' ')
}

function menuKeys(e: KeyboardEvent<HTMLDivElement>) {
  e.stopPropagation()
  const popup = e.currentTarget
  const current = e.target as HTMLElement
  if (e.key === 'Tab') {
    popup.hidePopover()
    return
  }
  if (e.key === ' ') {
    e.preventDefault()
    current.click()
    return
  }
  const actions = Array.from(popup.querySelectorAll<HTMLElement>('[role=menuitem]'))
  const index = actions.indexOf(current)
  let next
  if (e.key === 'ArrowDown') next = (index + 1) % actions.length
  else if (e.key === 'ArrowUp') next = (index + actions.length - 1) % actions.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = actions.length - 1
  else return
  e.preventDefault()
  actions[next].focus()
}

function WatchMenu({
  selection,
  close,
  change,
}: {
  selection: Selection
  close: () => void
  change: ChangeProgress
}) {
  const menu = useRef<HTMLDivElement>(null)
  const { item, resume, trigger, x, y, held } = selection
  const group = 'episodes' in item
  const items = group ? item.episodes : [item]
  const subject = group ? ('id' in item ? ' series' : ' season') : ''

  useLayoutEffect(() => {
    const popup = menu.current!
    trigger.focus({ preventScroll: true })
    popup.showPopover()
    const fit = (point: number, size: number, limit: number) =>
      Math.max(8, point + size + 8 <= limit ? point : point - size) + 'px'
    popup.style.left = fit(x, popup.offsetWidth, innerWidth)
    popup.style.top = fit(y, popup.offsetHeight, innerHeight)
    popup.querySelector<HTMLElement>('[role=menuitem]')!.focus({ preventScroll: true })
    const hide = () => popup.hidePopover()
    // Focusing a card can queue a scroll event before Shift+F10 opens the menu.
    const anchor = trigger.getBoundingClientRect()
    const onScroll = () => {
      const current = trigger.getBoundingClientRect()
      if (current.x !== anchor.x || current.y !== anchor.y) hide()
    }
    // Releasing a long press can synthesize a click outside the popover.
    // The browser would dismiss it before a React click handler can run.
    const release = (event: TouchEvent) => event.preventDefault()
    if (held) trigger.addEventListener('touchend', release, { passive: false, once: true })
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', hide)
    return () => {
      trigger.removeEventListener('touchend', release)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', hide)
      hide()
    }
  }, [trigger, x, y, held])

  function apply(action: Parameters<ChangeProgress>[1]) {
    menu.current!.hidePopover()
    trigger.focus({ preventScroll: true })
    close()
    void change(
      items.map((m) => m.id),
      action,
      resume,
    )
  }
  return (
    <div
      ref={menu}
      popover="auto"
      role="menu"
      aria-label={targetName(item)}
      className="popup watch-menu"
      onToggle={(e) => {
        if (e.newState === 'closed') close()
      }}
      onKeyDown={menuKeys}
    >
      {!group && (
        <a role="menuitem" tabIndex={-1} href={'#play/' + item.id}>
          <Play size={17} fill="currentColor" /> Play
        </a>
      )}
      {resume && (
        <button role="menuitem" tabIndex={-1} type="button" onClick={() => apply('dismiss')}>
          <CircleMinus size={17} /> Remove from Continue watching
        </button>
      )}
      {items.some((m) => !m.watched) && (
        <button role="menuitem" tabIndex={-1} type="button" onClick={() => apply('watched')}>
          <CircleCheck size={17} /> Mark{subject} as watched
        </button>
      )}
      {items.some((m) => m.watched || m.position > 0) && (
        <button role="menuitem" tabIndex={-1} type="button" onClick={() => apply('unwatched')}>
          <EyeOff size={17} /> Mark{subject} as unwatched
        </button>
      )}
    </div>
  )
}

// Keep one popover per view, even when a season contains hundreds of episodes.
export function useWatchMenu(change: ChangeProgress, resume = false) {
  const [selection, select] = useState<Selection>()
  const hold = useRef<number | undefined>(undefined)
  const cancel = () => {
    clearTimeout(hold.current)
    hold.current = undefined
  }
  useEffect(() => () => clearTimeout(hold.current), [])
  function bind(item: WatchTarget): HTMLAttributes<HTMLElement> {
    function show(trigger: HTMLElement, x: number, y: number) {
      select({ trigger, x, y, item, resume, held: hold.current !== undefined })
      cancel()
    }
    return {
      'aria-keyshortcuts': 'Shift+F10',
      onContextMenu(e) {
        e.preventDefault()
        if (selection?.held && selection.trigger === e.currentTarget) return
        show(e.currentTarget, e.clientX, e.clientY)
      },
      onKeyDown(e) {
        if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        show(e.currentTarget, rect.left + rect.width / 2, rect.top + rect.height / 2)
      },
      onPointerDown(e) {
        cancel()
        if (e.pointerType !== 'touch' || !e.isPrimary) return
        const { currentTarget, clientX, clientY } = e
        hold.current = window.setTimeout(() => show(currentTarget, clientX, clientY), 500)
      },
      onPointerCancel: cancel,
      onPointerUp: cancel,
      onPointerLeave: cancel,
    }
  }
  function more(item: WatchTarget, className = 'icon-btn') {
    return (
      <button
        type="button"
        {...bind(item)}
        className={className + ' watch-actions'}
        aria-label={targetName(item) + ' actions'}
        aria-haspopup="menu"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          select({ item, resume, trigger: e.currentTarget, x: rect.left, y: rect.bottom + 6 })
        }}
      >
        <Ellipsis size={20} />
      </button>
    )
  }
  return {
    bind,
    more,
    menu: selection && <WatchMenu selection={selection} close={() => select(undefined)} change={change} />,
  }
}
