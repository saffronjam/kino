import { usePreparation } from '../shared/preparation'
import { ActionPopup, popupKey, type Popup } from './actions'
import { watchGestures } from './platforms/platform'
import type { ChangeProgress } from '../src/watch-menu'
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ArrowLeft, LogOut, Search, UserRound } from 'lucide-react'
import { Brand } from '../src/brand'
import { isSeriesItem, message, type Media, type Library as Catalog } from '../src/api'
import { continueWatching, nextEpisode, seriesId, titles, type Title } from '../src/catalog'
import { HomeShelves } from '../shared/shelves'
import { defaultPreferences } from '../src/settings'
import { Account, handlePicker } from './preferences'
import { TVClient, type Profile } from './client'
import { Gallery, Browse, Details, Episodes } from './library'
import { RetryButton } from './retry'
import { PairScreen } from './pair'
import { Player } from './player'
import { move, focusable } from './navigation'
import { browser } from './platforms/browser'
import { samsung, type SamsungWindow } from './platforms/samsung'
import './tv.css'

declare const KINO_ORIGIN: string
declare const KINO_SAMSUNG: boolean
// Start the bundled variable font alongside authentication. Laying out every
// tab using Tizen's fallback font first causes a second layout and paint.
const fontReady = document.fonts.load('550 26px DM').catch(() => undefined)
const platform = KINO_SAMSUNG ? samsung(window as unknown as SamsungWindow) : browser

// The mark is already moving in the HTML shell. Load and paint Home
// underneath it, and let the first remote press through immediately.
function playIntro() {
  const intro = document.getElementById('kino-intro')
  if (!intro) return
  const flights = intro.getAnimations({ subtree: true })
  if (!flights.length || document.hidden) return intro.remove()
  function dismiss() {
    window.removeEventListener('keydown', dismiss, true)
    window.removeEventListener('pointerdown', dismiss, true)
    document.removeEventListener('visibilitychange', dismiss)
    intro?.remove()
  }
  window.addEventListener('keydown', dismiss, true)
  window.addEventListener('pointerdown', dismiss, true)
  document.addEventListener('visibilitychange', dismiss)
  void Promise.allSettled(flights.map((flight) => flight.finished)).then(() => {
    if (!intro.isConnected) return
    const fade = intro.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 220,
      easing: 'ease-in-out',
      fill: 'forwards',
    })
    fade.onfinish = dismiss
  })
}

const sections = ['Home', 'Movies', 'Series'] as const
const utilities = ['Search', 'Account'] as const
const nav = [...sections, ...utilities] as const
type Section = (typeof nav)[number]
type Entry = {
  page: Section | 'Details' | 'Episodes' | 'Confirm'
  id?: string
  focus?: string
  offset?: number
  index?: number
}
function App() {
  const [connected, setConnected] = useState<boolean>()
  const [client] = useState(() => new TVClient(KINO_ORIGIN, platform.storage, () => setConnected(false)))
  const paired = useCallback(() => setConnected(true), [])
  if (!(connected ?? client.paired)) return <PairScreen client={client} platform={platform} paired={paired} />
  return <Library client={client} />
}

// Making a grid inert drops focus. Keep its painted selection until focus
// returns so revealing it doesn't animate every visible thumbnail again.
function retainSelection(active: HTMLElement) {
  if (!active.matches('.tile, .episodes button')) return
  const group = active.closest('.episode-rows, .shelves') ?? active.closest('.tiles')
  group?.setAttribute('data-retained', '')
  active.setAttribute('data-retained', '')
}

// Mount Home first. Keep the three library tabs painted across short trips
// to Samsung Home. Repainting them on resume can block a whole crossfade.
function useTabs(section: Entry['page'], background: boolean, episodes: boolean) {
  type Surface = Section | 'alternate'
  const [tabs, setTabs] = useState<Partial<Record<Surface, 'warm' | 'parked'>>>({ Home: 'warm' })
  const [visible, setVisible] = useState(!document.hidden)
  const [keepEpisodes, setKeepEpisodes] = useState(false)
  useEffect(() => {
    if (episodes && visible) setKeepEpisodes(true)
  }, [episodes, visible])
  const park = useCallback(() => {
    setKeepEpisodes(false)
    setTabs((previous) => {
      const parked = { ...previous }
      for (const page of utilities) if (parked[page]) parked[page] = 'parked'
      delete parked.alternate
      return parked
    })
  }, [])
  const pending = useRef(0)
  useEffect(() => {
    const cancelLeave = () => {
      cancelAnimationFrame(pending.current)
      pending.current = 0
    }
    const unsubscribe = platform.lifecycle((active) => {
      cancelLeave()
      // Tizen can suspend JS as soon as the visibility event returns.
      flushSync(() => {
        setVisible(active)
        if (!active) park()
      })
    })
    return () => {
      cancelLeave()
      unsubscribe()
    }
  }, [park])
  const leave = useCallback(() => {
    if (pending.current) return
    // Drop the extra layers before Tizen suspends the app.
    flushSync(park)
    pending.current = requestAnimationFrame(() => {
      pending.current = requestAnimationFrame(() => {
        pending.current = 0
        platform.leave()
      })
    })
  }, [park])
  useEffect(() => {
    if (!visible) return
    const active = nav.find((page) => page === section)
    if (active && tabs[active] !== 'warm') {
      setTabs((previous) => ({ ...previous, [active]: 'warm' }))
      return
    }
    // At Home only prepare the two neighboring libraries. Mount the
    // utilities for layout and cache hits, but avoid rasterizing them
    // until the user moves in their direction. A direct visit always wins.
    const next =
      sections.find((page) => tabs[page] !== 'warm') ??
      (section === 'Movies' && !tabs.alternate ? 'alternate' : undefined) ??
      utilities.find((page) => !tabs[page] || (section !== 'Home' && tabs[page] !== 'warm'))
    if (!next || !background) return
    const state = section === 'Home' && (next === 'Search' || next === 'Account') ? 'parked' : 'warm'
    // Prepare the adjacent mosaic early on a cold launch. Search and
    // Account can wait for a break in navigation, including on resume.
    const delay = next === 'Movies' ? 0 : next === 'Series' ? 420 : 750
    let idle = 0
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      cancelIdleCallback(idle)
      clearTimeout(timer)
      timer = setTimeout(() => {
        idle = requestIdleCallback(
          () => {
            startTransition(() => setTabs((previous) => ({ ...previous, [next]: state })))
          },
          { timeout: next === 'Movies' ? 45 : 500 },
        )
      }, delay)
    }
    const frame = requestAnimationFrame(schedule)
    window.addEventListener('keydown', schedule)
    return () => {
      window.removeEventListener('keydown', schedule)
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      cancelIdleCallback(idle)
    }
  }, [tabs, visible, section, background])
  return { tabs, leave, keepEpisodes }
}

function Library({ client }: { client: TVClient }) {
  const [history, setHistory] = useState<Entry[]>([{ page: 'Home' }])
  const [lastSeries, keepSeries] = useState<string>()
  const [popup, open] = useState<Popup>()
  const lastTile = useRef<{ node: HTMLElement; next: Element | null; previous: Element | null } | null>(null)
  const [query, search] = useState('')
  const [data, load] = useState<{ profile: Profile; items: Media[]; sourceKinds: Catalog['sourceKinds'] }>()
  const [error, fail] = useState('')
  const [retrying, retry] = useState(false)
  const [start, play] = useState<number>()
  const generation = useRef(0)
  const invalidate = useCallback(() => {
    generation.current += 1
  }, [])
  const current = history[history.length - 1]
  const section = history[0].page
  const items = data?.items
  const sourceKinds = data?.sourceKinds
  const catalog = useMemo(() => titles(items || []), [items])
  const selected = current.id
    ? items?.find((m) => m.id === current.id) || catalog.find((m) => m.id === current.id)
    : undefined
  const playing = start !== undefined && !!selected && !('episodes' in selected)
  usePreparation({
    page: current.page,
    items,
    quality: data?.profile.prefs.quality ?? 'Auto',
    hero:
      !playing && current.page === 'Details' && selected && !('episodes' in selected) ? selected : undefined,
    playing: playing ? selected.id : undefined,
    capabilities: (m) => platform.capabilities(m),
    post: (body) => client.api('prepare', body),
  })
  const episodes = history.some((entry) => entry.page === 'Episodes')
  const show = lastSeries && catalog.find((m) => m.id === lastSeries)
  const nested = history.length > 1
  const root = useRef<HTMLDivElement>(null)
  const fingerprint = useRef<string>('')
  useEffect(watchGestures, [])
  useEffect(() => {
    const online = () => client.artwork.reconnect()
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [client])
  const refresh = useCallback(async () => {
    const n = ++generation.current
    try {
      const [profile, library] = await Promise.all([
        client.profile(),
        client.api<Catalog>('library'),
        fontReady,
      ])
      if (profile.version !== 1) throw Error('Update Kino TV to connect to this server.')
      if (generation.current === n) {
        const next = JSON.stringify([profile, library.items, library.sourceKinds])
        client.artwork.resumeFailed()
        if (next !== fingerprint.current) {
          fingerprint.current = next
          load({ profile, items: library.items, sourceKinds: library.sourceKinds })
        }
        fail('')
      }
    } catch (e) {
      if (generation.current === n) fail(message(e))
    }
  }, [client])
  useEffect(() => {
    if (playing) return
    void refresh()
    const timer = setInterval(() => {
      if (!document.hidden) void refresh()
    }, 30000)
    const unsubscribe = platform.lifecycle((active) => {
      if (active) {
        client.artwork.reconnect()
        void refresh()
      }
    })
    return () => {
      invalidate()
      clearInterval(timer)
      unsubscribe()
    }
  }, [playing, refresh, invalidate, client])
  const push = useCallback((entry: Entry) => {
    const active = document.activeElement as HTMLElement
    const pane = active.closest<HTMLElement>('.view')
    const index = pane ? Array.from(pane.querySelectorAll('[data-id]:not([inert] *)')).indexOf(active) : -1
    const saved = { focus: active.dataset.id, offset: pane?.scrollTop, index }
    retainSelection(active)
    setHistory((stack) => [...stack.slice(0, -1), { ...stack[stack.length - 1], ...saved }, entry])
  }, [])
  const select = useCallback(
    (m: Title) => {
      if ('episodes' in m) keepSeries(m.id)
      push({ page: 'episodes' in m ? 'Episodes' : 'Details', id: m.id })
    },
    [push],
  )
  const ready = !!data
  const { tabs, leave, keepEpisodes } = useTabs(section, ready && !nested && !playing && !popup, episodes)
  useLayoutEffect(() => {
    const pane = root.current?.querySelector('.tab-stack > .view')
    const fade = pane
      ?.getAnimations()
      .find((a) => a instanceof CSSTransition && a.transitionProperty === 'opacity')
    if (fade) client.artwork.deferPaint(fade)
  }, [section, client])
  const back = useCallback(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('.episode-surface.view')) retainSelection(active)
    if (!nested && section === 'Home') leave()
    else setHistory((stack) => (stack.length > 1 ? stack.slice(0, -1) : [{ page: 'Home' }]))
  }, [leave, nested, section])
  const change: ChangeProgress = async (media, action) => {
    const dismiss = action === 'dismiss'
    const watched = action === 'watched'
    try {
      if (dismiss) await client.api('library/dismiss', { media: media[0] })
      else await client.api('library/watched', { media, watched })
      invalidate()
      fingerprint.current = ''
      if (dismiss && section === 'Home' && history.length === 2) {
        flushSync(() => setHistory((stack) => (stack[1] === current ? [stack[0]] : stack)))
      }
      const ids = new Set(media)
      load(
        (previous) =>
          previous && {
            ...previous,
            items: previous.items.map((item) =>
              !ids.has(item.id) ? item : dismiss ? { ...item, dismissed: true } : { ...item, watched },
            ),
          },
      )
    } catch (e) {
      fail(message(e))
    }
  }
  // On launch, get the adjacent mosaic ready as soon as Home has painted.
  // A tab change, opening details or starting playback stops background work.
  useEffect(() => {
    const stack = root.current?.querySelector<HTMLElement>('.tab-stack')
    if (!stack || !ready || nested || playing || section === 'Account') return
    let timer: ReturnType<typeof setTimeout>
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(
        () => {
          stack.dataset.warm = ''
          client.artwork.schedule()
        },
        section === 'Home' ? 0 : 450,
      )
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      delete stack.dataset.warm
      client.artwork.schedule()
    }
  }, [ready, nested, playing, client, section])
  useLayoutEffect(() => {
    client.artwork.schedule()
    if (playing || !ready) return
    const pane = root.current?.querySelector<HTMLElement>('.view')
    if (!pane) return
    const tiles = pane.querySelectorAll<HTMLElement>('[data-id]:not([inert] *)')
    const target = current.focus
      ? Array.from(tiles).find((el) => el.dataset.id === current.focus)
      : pane.querySelector<HTMLElement>('button[data-retained]')
    const fallback =
      current.index !== undefined && current.index >= 0 && tiles[Math.min(current.index, tiles.length - 1)]
    const node =
      target ||
      fallback ||
      pane.querySelector<HTMLElement>('[data-start],.episodes button') ||
      (!nested ? root.current?.querySelector<HTMLElement>('nav [aria-current="page"]') : null) ||
      pane.querySelector<HTMLElement>(focusable)
    if (current.offset !== undefined) pane.scrollTop = current.offset
    else if (!nested) pane.scrollTop = 0
    node?.focus({ preventScroll: true })
    pane.querySelectorAll('[data-retained]').forEach((el) => el.removeAttribute('data-retained'))
    if (fallback && !target) node?.scrollIntoView({ block: 'nearest' })
  }, [current, nested, playing, ready, client])
  useLayoutEffect(() => {
    // A watch action or background refresh can remove the focused card.
    const previous = lastTile.current
    if (
      !previous ||
      (previous.node.isConnected && !previous.node.closest('[inert]')) ||
      playing ||
      popup ||
      document.activeElement !== document.body
    )
      return
    const pane = root.current?.querySelector('.view')
    const neighbor = [previous.next, previous.previous].find(
      (el) => el && pane?.contains(el) && !el.closest('[inert]'),
    )
    const next =
      (neighbor instanceof HTMLButtonElement
        ? neighbor
        : neighbor?.querySelector<HTMLElement>('[data-id]')) ||
      pane?.querySelector<HTMLElement>('[data-id]:not([inert] *),[data-start],.hide-watched') ||
      root.current?.querySelector<HTMLElement>('nav [aria-current]')
    next?.focus({ preventScroll: true })
  }, [items, playing, popup])
  useEffect(() => {
    if (playing) return
    return platform.subscribe((key) => {
      if (popup) return popupKey(key, () => open(undefined))
      if (current.page === 'Account' && handlePicker(key)) return
      // The listbox handles standard keys. Samsung's Return key arrives as
      // platform Back, and must dismiss only the open menu.
      const active = document.activeElement
      if (active instanceof HTMLButtonElement && active.matches('[role=combobox][aria-expanded=true]')) {
        if (key === 'back') active.click()
        return
      }
      const header = active?.closest('nav')
      if (header && (key === 'left' || key === 'right')) {
        const index = nav.findIndex((page) => page === section)
        const page = nav[index + (key === 'right' ? 1 : -1)]
        if (page) setHistory([{ page }])
      } else if (header && (key === 'down' || key === 'select')) {
        const target =
          document.querySelector<HTMLElement>(
            '.view input,.view .tile:not([inert] *),.view [data-pref="quality"]',
          ) ?? document.querySelector<HTMLElement>('.view .hide-watched')
        target?.focus()
      } else if (key === 'back') back()
      else if (key === 'play' || key === 'toggle') {
        const focused = document.activeElement as HTMLElement
        const item = items?.find((m) => focused.dataset.id?.endsWith(m.id))
        if (item) {
          select(item)
          play(item.position)
        } else if (selected && !('episodes' in selected)) play(selected.position)
      } else {
        if (header) return
        const pane = root.current?.querySelector<HTMLElement>('.view')
        const before = document.activeElement
        if (pane) move(key, pane)
        if (
          key === 'up' &&
          (document.activeElement?.closest('nav') || (!nested && pane && document.activeElement === before))
        ) {
          pane?.scrollTo(0, 0)
          document.querySelector<HTMLElement>('nav [aria-current]')?.focus()
        }
      }
    })
  })
  // Keep the library grids mounted, including Search. A query change only
  // needs to reconcile the search results, not the other tabs.
  const pages = useMemo(() => {
    const common = { client, select, open }
    const watching = continueWatching(items || [])
    const movies = catalog.filter((m) => !('episodes' in m))
    const series = catalog.filter((m) => 'episodes' in m)
    return {
      Home: (
        <HomeShelves watching={watching}>
          <Gallery {...common} items={watching} watching title="Continue watching" />
          <Gallery {...common} items={catalog.slice(0, 12)} title="Recently added" />
          <Gallery {...common} items={series.slice(0, 8)} title="Series" />
          {!catalog.length && <p>Your library is empty.</p>}
        </HomeShelves>
      ),
      Movies:
        sourceKinds && !sourceKinds.includes('movies') ? (
          <p>No source exists</p>
        ) : (
          <Browse {...common} items={movies} movies />
        ),
      Series:
        sourceKinds && !sourceKinds.includes('series') ? (
          <p>No source exists</p>
        ) : (
          <Browse {...common} items={series} />
        ),
    }
  }, [items, catalog, client, select, open, sourceKinds])
  const searchPage = useMemo(() => {
    const term = query.trim().toLowerCase()
    const results = term ? catalog.filter((m) => m.title.toLowerCase().includes(term)) : catalog
    return (
      <>
        <input
          type="search"
          data-id="query"
          aria-label="Search your library"
          placeholder="Search your library"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Gallery client={client} select={select} open={open} grid items={results} />
        {!results.length && <p>No titles found</p>}
      </>
    )
  }, [query, catalog, client, select, open])
  const accountPage = useMemo(() => {
    if (!data) return null
    const { profile } = data
    return (
      <Account
        profile={profile}
        host={new URL(client.origin).host}
        prefs={{ ...defaultPreferences, ...profile.prefs }}
        disconnect={() => push({ page: 'Confirm' })}
        save={async (next) => {
          await client.savePreferences(profile, next)
          invalidate()
          fingerprint.current = ''
          load(
            (previous) =>
              previous && {
                ...previous,
                profile: { ...previous.profile, prefs: next, localPreferences: !profile.canSavePreferences },
              },
          )
        }}
      />
    )
  }, [client, data, push, invalidate])
  if (!data)
    return (
      <main className="center">
        {error ? (
          <RetryButton
            busy={retrying}
            error={error}
            retry={() => {
              retry(true)
              void refresh().finally(() => retry(false))
            }}
          />
        ) : (
          <span role="status" className="spinner" />
        )}
      </main>
    )
  const { profile } = data
  const prefs = { ...defaultPreferences, ...profile.prefs }
  const panels = { ...pages, Search: searchPage, Account: accountPage }
  const following = playing ? nextEpisode(data.items, selected) : undefined
  return (
    <>
      {playing && (
        <Player
          platform={platform}
          client={client}
          media={selected}
          next={following}
          finish={(next) => {
            if (next) {
              setHistory([...history.slice(0, -1), { page: 'Details', id: next.id }])
              play(0)
              return
            }
            play(undefined)
            if (!isSeriesItem(selected)) return
            if (!following) setHistory([{ page: 'Series' }])
            else if (episodes) back()
            else {
              const id = seriesId(selected)
              keepSeries(id)
              setHistory([...history.slice(0, -1), { page: 'Episodes', id }])
            }
          }}
          start={start}
          prefs={prefs}
          back={() => play(undefined)}
        />
      )}
      <div
        ref={root}
        className="tv-browser"
        onFocusCapture={(e) => {
          const target = e.target as HTMLElement
          if (target.dataset.id) {
            const slot = target.closest('.resume-slot') || target
            lastTile.current = {
              node: target,
              next: slot.nextElementSibling,
              previous: slot.previousElementSibling,
            }
          }
        }}
        inert={playing}
        aria-hidden={playing}
      >
        <main className="library" inert={nested} aria-hidden={nested}>
          <header>
            <Brand />
            <nav aria-label="Library">
              <div className="library-tabs" data-current={section}>
                {sections.map((page) => (
                  <button
                    key={page}
                    aria-current={page === section ? 'page' : undefined}
                    onClick={() => setHistory([{ page }])}
                  >
                    {page}
                  </button>
                ))}
              </div>
              {utilities.map((page) => (
                <button
                  key={page}
                  aria-label={page}
                  aria-current={page === section ? 'page' : undefined}
                  onClick={() => setHistory([{ page, focus: page === 'Search' ? 'query' : undefined }])}
                >
                  {page === 'Account' ? <UserRound /> : <Search />}
                </button>
              ))}
            </nav>
          </header>
          <div className="tab-stack" data-single-grid={!tabs.alternate || undefined}>
            {nav.map((page) => (
              <div
                key={page}
                className={page === section ? (nested ? 'underlay' : 'view') : undefined}
                data-parked={(page !== section && tabs[page] !== 'warm') || undefined}
                inert={page !== section}
                aria-hidden={page !== section}
              >
                {(page === section || tabs[page]) &&
                  (page === 'Account' ? panels[page] : <div className="library-sheet">{panels[page]}</div>)}
              </div>
            ))}
          </div>
        </main>
        {/* Reuse the last virtualized grid. Recreating the image elements
            forces Tizen to decode the same cached blobs on every visit. */}
        {show && 'episodes' in show && (
          <div
            key={show.id}
            data-cached={!episodes || undefined}
            data-parked={(!episodes && !keepEpisodes) || undefined}
            className={'episode-surface nested' + (current.page === 'Episodes' ? ' view' : '')}
            inert={current.page !== 'Episodes'}
            aria-hidden={current.page !== 'Episodes'}
          >
            <Episodes client={client} select={select} back={back} open={open} show={show} />
          </div>
        )}
        {nested && !(current.page === 'Episodes' && show) && (
          <div className="view nested">
            {current.page === 'Confirm' ? (
              <div className="center">
                <h2>Disconnect this TV?</h2>
                <p>You’ll need to pair again to watch as {profile.name}.</p>
                <div className="tools">
                  <button onClick={back}>
                    <ArrowLeft />
                    Cancel
                  </button>
                  <button onClick={() => client.logout().catch((e) => fail(message(e)))}>
                    <LogOut />
                    Disconnect
                  </button>
                </div>
              </div>
            ) : !selected || 'episodes' in selected ? (
              <button onClick={back}>
                <ArrowLeft />
                This title is unavailable
              </button>
            ) : (
              <Details client={client} back={back} play={play} media={selected} open={open} />
            )}
          </div>
        )}
        {error && (
          <p className="tv-alert" role="alert">
            {error}
          </p>
        )}
        {popup && (
          <ActionPopup
            popup={popup}
            close={() => open(undefined)}
            change={change}
            play={(m) => {
              flushSync(() => open(undefined))
              if (current.page !== 'Details') select(m)
              play(m.position)
            }}
          />
        )}
      </div>
    </>
  )
}
playIntro()
createRoot(document.getElementById('root')!).render(<App />)
