import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ArrowLeft, LogOut, Search, UserRound } from 'lucide-react'
import { Brand } from '../src/brand'
import { message, type Media, type Library as Catalog } from '../src/api'
import { continueWatching, titles, type Title } from '../src/catalog'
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
const platform = KINO_SAMSUNG ? samsung(window as unknown as SamsungWindow) : browser
const sections = ['Home', 'Movies', 'Series'] as const
const utilities = ['Search', 'Account'] as const
const nav = [...sections, ...utilities] as const
type Section = (typeof nav)[number]
type Entry = { page: Section | 'Details' | 'Episodes' | 'Confirm'; id?: string; focus?: string }
function App() {
  const [connected, setConnected] = useState<boolean>()
  const [client] = useState(() => new TVClient(KINO_ORIGIN, platform.storage, () => setConnected(false)))
  const paired = useCallback(() => setConnected(true), [])
  if (!(connected ?? client.paired)) return <PairScreen client={client} platform={platform} paired={paired} />
  return <Library client={client} />
}

function Library({ client }: { client: TVClient }) {
  const [history, setHistory] = useState<Entry[]>([{ page: 'Home' }])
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
  const playing = start !== undefined
  const refresh = useCallback(async () => {
    const n = ++generation.current
    try {
      const [profile, library] = await Promise.all([client.profile(), client.api<Catalog>('library')])
      if (profile.version !== 1) throw Error('Update Kino TV to connect to this server.')
      if (generation.current === n) {
        load({ profile, items: library.items, sourceKinds: library.sourceKinds })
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
      if (active) void refresh()
    })
    return () => {
      invalidate()
      clearInterval(timer)
      unsubscribe()
    }
  }, [playing, refresh, invalidate])
  const push = useCallback((entry: Entry) => {
    const focus = (document.activeElement as HTMLElement)?.dataset.id
    setHistory((stack) => [...stack.slice(0, -1), { ...stack[stack.length - 1], focus }, entry])
  }, [])
  const select = useCallback(
    (m: Title) => {
      push({ page: 'episodes' in m ? 'Episodes' : 'Details', id: m.id })
    },
    [push],
  )
  function back() {
    if (history.length > 1) setHistory(history.slice(0, -1))
    else if (section !== 'Home') setHistory([{ page: 'Home' }])
    else platform.exit()
  }
  async function dismiss(media: string) {
    try {
      await client.api('library/dismiss', { media })
      invalidate()
      // Details replaces Home on TV. Restore the old layout before removing
      // the tile so its neighbours can animate from their original positions.
      if (section === 'Home' && history.length === 2) {
        flushSync(() => setHistory((stack) => (stack[1] === current ? [stack[0]] : stack)))
      } else if (document.activeElement?.matches('.details .tools button:last-child')) {
        document.querySelector<HTMLElement>('[data-start]')?.focus()
      }
      load(
        (previous) =>
          previous && {
            ...previous,
            items: previous.items.map((item) => (item.id === media ? { ...item, dismissed: true } : item)),
          },
      )
    } catch (e) {
      fail(message(e))
    }
  }
  const ready = !!data
  useLayoutEffect(() => {
    if (playing) return
    if (history.length === 1 && !current.focus && ready) {
      document.querySelector('.tab-stack .view')?.scrollTo(0, 0)
      window.scrollTo(0, 0)
      document.querySelector<HTMLElement>('nav [aria-current]')?.focus({ preventScroll: true })
      return
    }
    const target =
      current.focus &&
      Array.from(document.querySelectorAll<HTMLElement>('.view [data-id]')).find(
        (el) => el.dataset.id === current.focus,
      )
    const node =
      target ||
      document.querySelector<HTMLElement>('[data-start],.episodes button') ||
      document.querySelector<HTMLElement>('[aria-current="page"]') ||
      document.querySelector<HTMLElement>(focusable)
    window.scrollTo(0, 0)
    node?.focus({ preventScroll: true })
    node?.scrollIntoView({ block: 'nearest' })
  }, [current, history.length, playing, ready])
  useEffect(() => {
    if (playing) return
    return platform.subscribe((key) => {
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
          document.querySelector<HTMLElement>('.view input,.view .tile,.view [data-pref="quality"]') ??
          document.querySelector<HTMLElement>('.view .hide-watched')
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
        const pane = document.querySelector<HTMLElement>('.tab-stack .view')
        const before = document.activeElement
        move(key, pane || document.body)
        if (
          key === 'up' &&
          (document.activeElement?.closest('nav') || (pane && document.activeElement === before))
        ) {
          pane?.scrollTo(0, 0)
          document.querySelector<HTMLElement>('nav [aria-current]')?.focus()
        }
      }
    })
  })
  // Keep the library grids mounted, including Search. A query change only
  // needs to reconcile the search results, not the other tabs.
  const restore = current.focus === 'query' ? undefined : current.focus
  const pages = useMemo(() => {
    const common = { client, select, restore }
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
  }, [items, catalog, client, select, restore, sourceKinds])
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
        <Gallery client={client} select={select} restore={restore} items={results} />
        {!results.length && <p>No titles found</p>}
      </>
    )
  }, [query, catalog, client, select, restore])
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
  if (playing && selected && !('episodes' in selected))
    return (
      <Player
        platform={platform}
        client={client}
        media={selected}
        start={start}
        prefs={prefs}
        back={() => play(undefined)}
      />
    )
  const panels = {
    ...pages,
    Search: searchPage,
    Account: current.page === 'Account' && (
      <Account
        profile={profile}
        host={new URL(client.origin).host}
        prefs={prefs}
        disconnect={() => push({ page: 'Confirm' })}
        save={async (next) => {
          await client.savePreferences(profile, next)
          invalidate()
          load(
            (previous) =>
              previous && {
                ...previous,
                profile: {
                  ...previous.profile,
                  prefs: next,
                  localPreferences: !profile.canSavePreferences,
                },
              },
          )
        }}
      />
    ),
  }
  return (
    <main className={current.page === 'Details' && selected ? 'library hero' : 'library'}>
      {history.length === 1 && (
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
      )}
      {error && <p role="alert">{error}</p>}
      {history.length === 1 ? (
        <div className="tab-stack">
          {nav.map((page) => (
            <div
              key={page}
              className={page === current.page ? 'view' : undefined}
              inert={page !== current.page}
              aria-hidden={page !== current.page}
            >
              {panels[page]}
            </div>
          ))}
        </div>
      ) : (
        <div key={current.page} className="view nested">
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
          ) : !selected ? (
            <button onClick={back}>
              <ArrowLeft />
              This title is unavailable
            </button>
          ) : 'episodes' in selected ? (
            <Episodes client={client} select={select} back={back} show={selected} />
          ) : (
            <Details
              client={client}
              back={back}
              play={play}
              media={selected}
              dismiss={() => dismiss(selected.id)}
            />
          )}
        </div>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
