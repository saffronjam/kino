import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CircleMinus, Play } from 'lucide-react'
import { type Media, duration, episode } from './api'
import { cover, titleLink, type Title } from './catalog'

export type Dismiss = (id: string) => Promise<boolean>

export function Mosaic({ items, heading, dismiss }: { items: Title[]; heading?: string; dismiss?: Dismiss }) {
  if (!items.length) return null
  return (
    <section>
      {heading && <h2>{heading}</h2>}
      <div className="mosaic-grid">
        {items.map((m) => {
          const photo = cover(m)
          const series = 'episodes' in m
          const links = (
            <>
              <a
                className="mosaic-photo reveal"
                href={titleLink(m)}
                aria-keyshortcuts={dismiss && 'Shift+F10'}
              >
                {photo && (
                  <img alt="" loading="lazy" src={photo} onError={(e) => (e.currentTarget.hidden = true)} />
                )}
                <div>
                  <strong>{m.title}</strong>
                  <small>
                    {[
                      series ? m.year : episode(m) || m.year,
                      series
                        ? m.episodes.length + (m.episodes.length === 1 ? ' episode' : ' episodes')
                        : dismiss
                          ? duration(m.duration - m.position) + ' left'
                          : duration(m.duration),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
                {dismiss && !series && m.duration > 0 && (
                  <span className="progress">
                    <span style={{ width: (100 * m.position) / m.duration + '%' }} />
                  </span>
                )}
              </a>
              {!series && (
                <a className="view-play" href={'#play/' + m.id} aria-label={'Play ' + m.title}>
                  <Play fill="currentColor" />
                </a>
              )}
            </>
          )
          return dismiss && !series ? (
            <WatchingCard key={m.id} item={m} dismiss={dismiss}>
              {links}
            </WatchingCard>
          ) : (
            <article key={m.id}>{links}</article>
          )
        })}
      </div>
    </section>
  )
}

type WatchingProps = { item: Media; dismiss: Dismiss; children: ReactNode }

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

function WatchingCard({ item, dismiss, children }: WatchingProps) {
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLAnchorElement | null>(null)
  const hold = useRef<number | undefined>(undefined)
  const [pending, setPending] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => () => clearTimeout(hold.current), [])
  useEffect(() => {
    if (!open) return
    const hide = () => menu.current?.hidePopover()
    window.addEventListener('scroll', hide)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide)
      window.removeEventListener('resize', hide)
    }
  }, [open])

  function show(link: HTMLAnchorElement, x: number, y: number) {
    const popup = menu.current!
    if (pending || popup.contains(link)) return
    if (popup.matches(':popover-open')) popup.hidePopover()
    trigger.current = link
    link.focus({ preventScroll: true })
    popup.showPopover()
    const fit = (point: number, size: number, limit: number) =>
      Math.max(8, point + size + 8 <= limit ? point : point - size) + 'px'
    popup.style.left = fit(x, popup.offsetWidth, innerWidth)
    popup.style.top = fit(y, popup.offsetHeight, innerHeight)
    popup.querySelector('a')!.focus({ preventScroll: true })
  }

  async function remove() {
    menu.current!.hidePopover()
    const link = trigger.current!
    link.focus({ preventScroll: true })
    setPending(true)
    const removed = await dismiss(item.id)
    setPending(false)
    if (removed && document.activeElement === link) {
      const card = link.closest('article')!
      const next = card.nextElementSibling ?? card.previousElementSibling
      const target = next ?? card.closest('section')?.nextElementSibling
      target?.querySelector<HTMLAnchorElement>('.mosaic-photo')?.focus({ preventScroll: true })
    }
  }

  return (
    <article
      className="watching-card"
      aria-busy={pending}
      onContextMenu={(e) => {
        e.preventDefault()
        clearTimeout(hold.current)
        const link = (e.target as Element).closest('a')
        if (link) show(link, e.clientX, e.clientY)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
        e.preventDefault()
        const link = e.target as HTMLAnchorElement
        const rect = link.getBoundingClientRect()
        show(link, rect.left + rect.width / 2, rect.top + rect.height / 2)
      }}
      onPointerDown={(e) => {
        clearTimeout(hold.current)
        if (e.pointerType !== 'touch' || !e.isPrimary || menu.current?.contains(e.target as Node)) return
        menu.current?.hidePopover()
        const link = (e.target as Element).closest('a')
        if (!link) return
        hold.current = window.setTimeout(() => show(link, e.clientX, e.clientY), 500)
      }}
      onPointerCancel={() => clearTimeout(hold.current)}
      onPointerUp={() => clearTimeout(hold.current)}
      onTouchEnd={(e) => {
        // A synthetic click after a long press would dismiss the menu and open the title.
        const popup = menu.current!
        if (popup.matches(':popover-open') && !popup.contains(e.target as Node)) e.preventDefault()
      }}
    >
      {children}
      <div
        ref={menu}
        popover="auto"
        role="menu"
        aria-label={[item.title, episode(item)].filter(Boolean).join(' ')}
        className="popup watch-menu"
        onToggle={(e) => setOpen(e.newState === 'open')}
        onKeyDown={menuKeys}
      >
        <a role="menuitem" tabIndex={-1} href={'#play/' + item.id}>
          <Play size={17} fill="currentColor" /> Play
        </a>
        <button role="menuitem" tabIndex={-1} type="button" onClick={remove}>
          <CircleMinus size={17} /> Remove from Continue watching
        </button>
      </div>
    </article>
  )
}
