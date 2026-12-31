import { VideoSpecs, audioTracks, TrackSummary } from '../shared/metadata'
import { usePreparation } from '../shared/preparation'
import { useLibraryHistory, type Filters } from './library-history'
import { useResultsTransition } from '../shared/results'
import { ArtworkImage } from './artwork'
import { type ReactNode, useCallback, useEffect, useState, useRef, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  Film,
  Fingerprint,
  FolderOpen,
  House,
  LoaderCircle,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  SlidersHorizontal,
  Tv,
  UserRound,
} from 'lucide-react'
import '@fontsource-variable/dm-sans'
import './style.css'
import './app.css'
import {
  type Account,
  type Library,
  type Media,
  type SourceKind,
  api,
  isSeriesItem,
  duration,
  passkey,
  message,
} from './api'
import { Brand, ServerVersion } from './brand'
import { BusyIcon } from './busy-icon'
import { Dialog } from './dialog'
import { AccountDialog } from './account'
import { FolderPicker } from './sources'
import { Setup } from './setup'
import { LibrarySearch } from './search'
import { Skeleton, useLoadingDelay } from './skeleton'
import { PageScrollbar } from './scrollbar'
import { continueWatching, episodeName, filterTitles, nextEpisode, seriesId, titles } from './catalog'
import { HideWatched } from '../shared/hide-watched'
import { HeroMetadata } from '../shared/hero-metadata'
import { HomeShelves } from '../shared/shelves'
import { SeriesView } from './series'
import { subtitleLabel } from './media-labels'
import { Dropdown } from './dropdown'
import { Mosaic } from './mosaic'
import { useWatchMenu, type ChangeProgress } from './watch-menu'
import { PreferenceDialog } from './preferences'
import { defaultPreferences } from './settings'
const loadPlayer = () => import('./player')
const Player = lazy(loadPlayer)
const loadAdmin = () => import('./admin')
const Admin = lazy(loadAdmin)
function signInMessage(e: unknown) {
  if (e instanceof Error) {
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') return 'Sign-in cancelled or timed out'
    if (e.name === 'SecurityError') return 'Check the Kino address'
    if (e.name === 'NotSupportedError') return 'Passkeys unavailable'
    if (e instanceof TypeError && e.message === 'Failed to fetch') return 'Cannot reach Kino'
  }
  const text = message(e)
  return text && text.length <= 42 ? text : 'Could not sign in. Try again.'
}
function SignIn({ route, done }: { route: string; done: () => void }) {
  const [action, token] = route.split('/')
  const join = ['invite', 'bootstrap', 'recover'].includes(action)
  const [link, setLink] = useState<'pending' | 'valid' | 'expired' | 'offline'>('pending')
  const [check, recheck] = useState(0)
  useEffect(() => {
    if (!join) return
    let alive = true
    let timer: number
    api<{ remaining: number }>('link', { kind: action, token })
      .then(({ remaining }) => {
        if (!alive) return
        if (!remaining) return setLink('expired')
        setLink('valid')
        timer = window.setTimeout(() => setLink('expired'), remaining * 1000)
      })
      .catch(() => {
        if (alive) setLink('offline')
      })
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [action, token, join, check])
  const [name, set] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState({ text: '', active: false })
  const recover = action === 'recover'
  const feedback = !join && error.active
  const label = join ? 'Create passkey' : 'Sign in with passkey'
  useEffect(() => {
    if (!feedback) return
    // Keep the text mounted for the fade back to the normal label.
    const timer = window.setTimeout(() => fail((previous) => ({ ...previous, active: false })), 2000)
    return () => window.clearTimeout(timer)
  }, [feedback])
  if (join && link === 'pending') return <LoadingScreen />
  if (join && link !== 'valid')
    return (
      <main className="signin">
        <section className="setup">
          <Brand />
          {link === 'offline' ? (
            <>
              <h1>Couldn’t check this link</h1>
              <button
                className="button primary"
                onClick={() => {
                  setLink('pending')
                  recheck(check + 1)
                }}
              >
                <RefreshCw size={18} /> Try again
              </button>
            </>
          ) : (
            <>
              <h1>Link expired or already used</h1>
              {action !== 'bootstrap' && (
                <p>
                  {recover
                    ? 'Ask your administrator for a new recovery link.'
                    : 'Ask your administrator for a new invite.'}
                </p>
              )}
              <a className="button primary" href="#home">
                <ArrowLeft size={18} /> Back to Kino
              </a>
            </>
          )}
        </section>
      </main>
    )
  return (
    <main className="signin">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || feedback) return
          wait(true)
          fail({ text: '', active: false })
          try {
            await passkey(join ? { name, token } : { login: true })
            if (action !== 'pair' && action !== 'account') history.replaceState(null, '', '#home')
            done()
          } catch (e) {
            if (join) recheck(check + 1)
            fail({ text: join ? message(e) : signInMessage(e), active: true })
          } finally {
            wait(false)
          }
        }}
      >
        <Brand />
        {join && (
          <h2>
            {recover
              ? 'Recover account'
              : action === 'bootstrap'
                ? 'Create administrator'
                : 'Join the library'}
          </h2>
        )}
        {join && !recover && (
          <label>
            <span>Username</span>
            <input
              autoFocus
              autoComplete="username"
              required
              minLength={2}
              maxLength={40}
              value={name}
              onChange={(e) => set(e.target.value)}
            />
          </label>
        )}
        {join && recover && (
          <small>Creating your new passkey will remove the old ones and sign out other devices.</small>
        )}
        <button
          type="submit"
          className="button primary"
          data-error={feedback}
          aria-label={feedback ? error.text : label}
          aria-disabled={busy || feedback}
          aria-busy={busy}
        >
          <span className="signin-label" aria-hidden>
            <BusyIcon icon={Fingerprint} />
            {label}
          </span>
          {!join && (
            <span className="signin-failure" aria-hidden>
              <CircleAlert size={21} />
              <span>{error.text}</span>
            </span>
          )}
        </button>
        {join ? (
          error.active && <small role="alert">{error.text}</small>
        ) : (
          <span className="signin-announcement" role="alert">
            {feedback ? error.text : ''}
          </span>
        )}
      </form>
    </main>
  )
}
function LoadingMosaic({ home }: { home: boolean }) {
  const visible = useLoadingDelay()
  if (!visible) return null
  return (
    <section aria-busy="true" aria-label="Loading titles">
      {home && (
        <h2>
          <Skeleton width="8em" />
        </h2>
      )}
      <div className="mosaic-grid">
        {Array.from({ length: 6 }, (_, index) => (
          <article key={index} aria-hidden="true">
            <div className="mosaic-photo skeleton" />
          </article>
        ))}
      </div>
    </section>
  )
}
function Tracks({ label, values }: { label: string; values: ReactNode[] }) {
  const [open, show] = useState(false)
  const limit = 2
  if (!values.length) return 'None'
  return (
    <>
      <TrackSummary values={values} limit={limit} />
      {values.length > limit && (
        <>
          {' '}
          <button className="more-tracks" aria-haspopup="dialog" onClick={() => show(true)}>
            and {values.length - limit} more…
          </button>
        </>
      )}
      {open && (
        <Dialog title={label} close={() => show(false)}>
          <ul className="track-list">
            {values.map((value, i) => (
              <li key={i}>{value}</li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  )
}
function MovieData({ m }: { m?: Media }) {
  const values = m && {
    Video: <VideoSpecs media={m} />,
    Bitrate: (m.bitrate / 1e6).toFixed(1) + ' Mbps',
    Audio: <Tracks label="Audio" values={audioTracks(m.audio)} />,
    Subtitles: <Tracks label="Subtitles" values={m.subtitles.map(subtitleLabel)} />,
  }
  const columns = [
    ['Video', 'Bitrate'],
    ['Audio', 'Subtitles'],
  ] as const
  return (
    <div className="movie-data">
      {columns.map((fields) => (
        <dl key={fields[0]}>
          {fields.map((field) => (
            <div key={field}>
              <dt>{field}</dt>
              <dd>{values ? values[field] : <Skeleton width="9em" />}</dd>
            </div>
          ))}
        </dl>
      ))}
    </div>
  )
}
function LoadingDetails() {
  const visible = useLoadingDelay()
  if (!visible) return null
  return (
    <main className="movie-view" aria-busy="true" aria-label="Loading title">
      <section className="hero">
        <div className="backdrop skeleton" />
        <div className="feature">
          <h1>
            <Skeleton width="74%" />
          </h1>
          <div className="meta">
            <Skeleton width="9em" />
          </div>
          <div className="actions">
            <span className="button skeleton" />
          </div>
        </div>
      </section>
      <div className="details-body">
        <MovieData />
      </div>
    </main>
  )
}
function Browse({
  page,
  initialFilters,
  saveFilters,
  items,
  busy,
  sourceKinds,
  sourceAdded,
  admin,
  change,
}: {
  page: string
  initialFilters?: Filters
  saveFilters: (filters: Filters) => void
  items: Media[]
  busy: boolean
  sourceKinds?: Library['sourceKinds']
  sourceAdded: (kind: SourceKind) => void
  admin: boolean
  change: ChangeProgress
}) {
  const [adding, setAdding] = useState(false)
  const [filters, setFilters] = useState(
    initialFilters ?? { hideWatched: false, genre: 'All genres', order: 'Recently added' },
  )
  const { hideWatched, genre, order } = filters
  const results = useResultsTransition(genre, order, hideWatched)
  function update(patch: Partial<Filters>) {
    const next = { ...filters, ...patch }
    setFilters(next)
    saveFilters(next)
  }
  const series = page === 'series',
    home = page === 'home'
  const active = home ? continueWatching(items) : []
  const all = titles(items.filter((m) => home || series === isSeriesItem(m)))
  const kind = series ? 'series' : 'movies'
  const missing = !home && sourceKinds && !sourceKinds.includes(kind)
  const loading = !missing && busy && !all.length
  const genres = Array.from(new Set(all.flatMap((m) => m.genres))).sort()
  const sorted = filterTitles(all, genre, hideWatched).sort((a, b) =>
    order === 'Title'
      ? a.title.localeCompare(b.title)
      : order === 'Release year'
        ? (b.year || 0) - (a.year || 0)
        : b.added - a.added,
  )
  return (
    <main className="view-body library-content">
      {home ? (
        <HomeShelves watching={active}>
          <Mosaic heading="Continue watching" items={active} change={change} resume />
          <Mosaic items={all.slice(0, 12)} heading="Recently added" change={change} />
        </HomeShelves>
      ) : (
        <div className="view-head">
          <h1>{series ? 'Series' : 'Movies'}</h1>
          {all.length > 0 && (
            <div className="filters">
              <Dropdown
                label="Genre"
                value={genre}
                options={['All genres', ...genres]}
                icon={<SlidersHorizontal size={16} />}
                onChange={(genre) => update({ genre })}
              />
              <Dropdown
                label="Sort by"
                value={order}
                options={['Recently added', 'Title', 'Release year']}
                onChange={(order) => update({ order })}
              />
              {!series && (
                <HideWatched checked={hideWatched} onChange={(hideWatched) => update({ hideWatched })} />
              )}
            </div>
          )}
        </div>
      )}
      <div ref={results}>
        {loading ? <LoadingMosaic home={home} /> : !home && <Mosaic items={sorted} change={change} />}
        {!loading && !sorted.length && (
          <div className="empty">
            {missing ? (
              <>
                {series ? <Tv /> : <Film />}
                <h2>No source exists</h2>
                {admin && (
                  <button className="button primary" onClick={() => setAdding(true)}>
                    <Plus size={18} /> Add folder
                  </button>
                )}
              </>
            ) : (
              <>
                <Clapperboard />
                <h2>
                  {home
                    ? 'Your library is empty'
                    : hideWatched && all.length
                      ? 'No unwatched movies'
                      : 'No titles found'}
                </h2>
                {!all.length &&
                  admin &&
                  (sourceKinds?.length === 0 ? (
                    <button className="button primary" onClick={() => (location.hash = 'admin/sources')}>
                      <FolderOpen size={18} /> Set up library sources
                    </button>
                  ) : (
                    <a href="#admin/jobs">View library jobs</a>
                  ))}
              </>
            )}
          </div>
        )}
      </div>
      {adding && admin && (
        <FolderPicker
          initialKind={kind}
          close={() => setAdding(false)}
          save={async (source) => {
            await api('admin', { action: 'add-source', value: source })
            sourceAdded(source.kind)
          }}
        />
      )}
    </main>
  )
}
function Details({ m, change }: { m: Media; change: ChangeProgress }) {
  const { bind, more, menu } = useWatchMenu(change)
  const isEpisode = isSeriesItem(m)
  const [expanded, expand] = useState(false)
  return (
    <main className={isEpisode ? 'movie-view episode-view' : 'movie-view'}>
      <section className="hero">
        <div className="backdrop">{<ArtworkImage imageKey={m.cover} />}</div>
        <div className="feature">
          <h1>{isEpisode ? episodeName(m) : m.title}</h1>
          {isEpisode && (
            <a className="series-link" href={'#series/' + seriesId(m)}>
              {m.title}
              <ChevronRight size={18} />
            </a>
          )}
          <HeroMetadata media={m} />
          {m.overview &&
            (isEpisode && m.overview.length > 130 ? (
              <p>
                {m.overview.slice(0, 125).replace(/\s+\S*$/, '')}…{' '}
                <button className="read-more" onClick={() => expand(true)}>
                  More
                </button>
              </p>
            ) : (
              <p>{m.overview}</p>
            ))}
          {expanded && (
            <Dialog title={episodeName(m)} close={() => expand(false)}>
              <p>{m.overview}</p>
            </Dialog>
          )}
          <div className="actions">
            <a className="button primary" {...bind(m)} href={'#play/' + m.id}>
              <Play fill="currentColor" size={18} />
              {m.position ? 'Resume' : isEpisode ? 'Play episode' : 'Play movie'}
            </a>
            {m.position > 0 && (
              <a className="button glass" href={'#play/' + m.id + '/start'}>
                <RotateCcw size={18} />
                Restart
              </a>
            )}
            {more(m, 'button glass')}
          </div>
          {m.position > 0 && (
            <div className="resume-progress">
              <span className="progress">
                <span style={{ width: (100 * m.position) / m.duration + '%' }} />
              </span>
              {duration(m.duration - m.position)} left
            </div>
          )}
        </div>
      </section>
      <div className="details-body">
        <MovieData m={m} />
      </div>
      {menu}
    </main>
  )
}
function LoadingScreen() {
  const visible = useLoadingDelay()
  return (
    <div className="loading-screen" role="status" aria-label="Loading">
      {visible && <LoaderCircle className="spin" />}
    </div>
  )
}
function App() {
  const [acc, account] = useState<Account | null>(),
    [needsBootstrap, setup] = useState(false),
    [catalog, library] = useState<Library>(),
    [libraryError, libraryFailed] = useState(''),
    [attempt, retry] = useState(0),
    [error, fail] = useState('')
  const [panel, setPanel] = useState<'account' | 'preferences'>(),
    [menu, open] = useState(false)
  const { view, navigate, searchOpen, showSearch, saveFilters } = useLibraryHistory(acc?.user.id)
  const route = view.route
  useEffect(() => {
    if (acc?.user.admin) void loadAdmin().catch(() => {})
  }, [acc?.user.admin])
  const profile = useRef<HTMLDivElement>(null)
  const [destination, id, start] = route.split('/')
  const accountLink = destination === 'account' || destination === 'pair'
  const page = accountLink ? 'home' : destination
  function openPanel(name: 'account' | 'preferences') {
    // The menu item unmounts. Return focus to the persistent trigger on dismissal.
    profile.current?.querySelector('button')?.focus()
    open(false)
    setPanel(name)
  }
  function closePanel() {
    setPanel(undefined)
    if (accountLink) {
      history.replaceState(null, '', '#home')
      navigate('home')
    }
  }
  const items = catalog?.items ?? []
  const busy = catalog?.busy ?? true
  const refresh = useCallback(() => {
    api<{ account: Account | null; bootstrapRequired: boolean }>('session')
      .then(({ account: d, bootstrapRequired }) => {
        setup(bootstrapRequired)
        account(d ? { ...d, prefs: { ...defaultPreferences, ...d.prefs } } : null)
      })
      .catch((e) => {
        fail(message(e))
        account(null)
      })
  }, [])
  useEffect(() => {
    const change = () => {
      navigate(location.hash.slice(1) || 'home')
      open(false)
      setPanel(undefined)
    }
    const exit = () => {
      setPanel(undefined)
      account(null)
      library(undefined)
      libraryFailed('')
    }
    const pointerDown = (e: PointerEvent) => {
      document.documentElement.dataset.pointerFocus = ''
      if (!profile.current?.contains(e.target as Node)) open(false)
    }
    // Chromium can switch :focus-visible on for a clicked control on Shift alone.
    const keyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End')
        delete document.documentElement.dataset.pointerFocus
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('signedout', exit)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('keydown', keyDown, true)
    refresh()
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('signedout', exit)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('keydown', keyDown, true)
      delete document.documentElement.dataset.pointerFocus
    }
  }, [refresh, navigate])
  const title = items.find((m) => m.id === id)
  usePreparation({
    page: route,
    items,
    quality: acc?.prefs.quality ?? 'Auto',
    hero: page === 'title' ? title : undefined,
    playing: page === 'play' ? id : undefined,
    capabilities: async (m) => (await loadPlayer()).capabilities(m, document.createElement('video')),
    post: (body) => api('prepare', body),
  })
  useEffect(() => {
    let name = ''
    if (page === 'admin' && acc?.user.admin) name = 'Administration'
    if ((page === 'play' || page === 'title') && title) {
      name = title.title
      if (title.episode != null) {
        name += ' E' + title.episode
        if (title.season != null) name += 'S' + title.season
      }
    }
    document.title = name ? name + ' - Kino' : 'Kino'
  }, [page, title, acc?.user.admin])
  const outsideLibrary = (page === 'play' && !!title) || (page === 'admin' && !!acc?.user.admin)
  useEffect(() => {
    if (!acc || outsideLibrary) return
    let valid = true
    let timer: number
    async function load() {
      try {
        const result = await api<Library>('library')
        if (!valid) return
        library((previous) =>
          previous && JSON.stringify(previous) === JSON.stringify(result) ? previous : result,
        )
        libraryFailed('')
        timer = window.setTimeout(load, result.busy ? 3000 : 30000)
      } catch (e) {
        if (!valid) return
        libraryFailed(message(e))
        timer = window.setTimeout(load, 3000)
      }
    }
    load()
    return () => {
      valid = false
      clearTimeout(timer)
    }
  }, [acc, outsideLibrary, route, attempt])
  const changeProgress: ChangeProgress = async (media, action) => {
    const dismiss = action === 'dismiss'
    const watched = action === 'watched'
    try {
      fail('')
      await Promise.all([
        dismiss ? api('library/dismiss', { media: media[0] }) : api('library/watched', { media, watched }),
        dismiss &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches &&
          new Promise((resolve) => setTimeout(resolve, 160)),
      ])
      const ids = new Set(media)
      library(
        (current) =>
          current && {
            ...current,
            items: current.items.map((item) => {
              if (!ids.has(item.id)) return item
              return dismiss ? { ...item, dismissed: true } : { ...item, watched }
            }),
          },
      )
      // Invalidate any poll that started before the change.
      retry((n) => n + 1)
    } catch (e) {
      fail(message(e))
    }
  }
  const series =
    page === 'series' && id ? titles(items).find((m) => m.id === id && 'episodes' in m) : undefined
  if (acc === undefined) return <LoadingScreen />
  const registration = ['invite', 'bootstrap', 'recover'].includes(page)
  if (needsBootstrap && !registration) return <Setup refresh={refresh} />
  if (!acc || registration)
    return (
      <SignIn
        key={route}
        route={route}
        done={() => {
          account(undefined)
          navigate(location.hash.slice(1) || 'home')
          refresh()
        }}
      />
    )
  if (page === 'admin' && acc.user.admin)
    return <Admin view={view} user={acc.user.id} serverVersion={acc.serverVersion} />
  if (page === 'play' && title) {
    const following = nextEpisode(items, title)
    function replace(route: string) {
      // Back should never replay a completed episode.
      if (view.libraryOrigin === route) return history.back()
      history.replaceState(null, '', '#' + route)
      navigate(route)
    }
    return (
      <Player
        next={following}
        back={() => (view.libraryOrigin ? history.back() : replace('title/' + title.id))}
        finish={(next) => {
          if (next) return replace('play/' + next.id + '/start')
          if (!isSeriesItem(title)) return replace('title/' + title.id)
          replace(following ? 'series/' + seriesId(title) : 'series')
        }}
        m={title}
        prefs={acc.prefs}
        restart={start === 'start'}
        admin={acc.user.admin}
      />
    )
  }
  return (
    <div className="library-view">
      <header className={page === 'title' && title?.cover ? 'over-art' : 'solid'}>
        <Brand />
        <nav className="library-tabs" data-current={page}>
          {[
            ['home', 'Home', House],
            ['movies', 'Movies', Film],
            ['series', 'Series', Tv],
          ].map(([key, label, Icon]) => (
            <a
              key={String(key)}
              className="nav-link"
              aria-current={page === key ? 'page' : undefined}
              href={'#' + String(key)}
            >
              <Icon size={20} />
              {String(label)}
            </a>
          ))}
        </nav>
        <div className="tools">
          <button className="icon-btn" aria-label="Search" onClick={() => showSearch(true)}>
            <Search size={22} />
          </button>
          <div className="profile" ref={profile}>
            <button className="avatar" aria-label="Profile" onClick={() => open(!menu)}>
              <span>{acc.user.name[0].toUpperCase()}</span>
              <ChevronDown size={14} />
            </button>
            {menu && (
              <aside className="popup profile-menu">
                <div className="user">{acc.user.name}</div>
                <button className="profile-link" onClick={() => openPanel('account')}>
                  <UserRound size={18} /> Account
                </button>
                <button className="profile-link" onClick={() => openPanel('preferences')}>
                  <SlidersHorizontal size={18} /> Preferences
                </button>
                {acc.user.admin && (
                  <a className="profile-link" href="#admin/activity">
                    <Server size={18} /> Administration
                  </a>
                )}
                <button
                  className="profile-link"
                  onClick={async () => {
                    await api('account', { action: 'logout' })
                    location.hash = 'home'
                    account(null)
                    library(undefined)
                    libraryFailed('')
                  }}
                >
                  <LogOut size={18} />
                  Sign out
                </button>
                <ServerVersion version={acc.serverVersion} />
              </aside>
            )}
          </div>
        </div>
      </header>
      {error && (
        <button className="toast" role="alert" onClick={() => fail('')}>
          {error}
        </button>
      )}
      {libraryError && items.length > 0 && (
        <p className="toast" role="alert">
          {libraryError}
        </p>
      )}
      {libraryError && !items.length ? (
        <main className="view-body">
          <div className="empty">
            <CircleAlert />
            <h2>Couldn’t load the library</h2>
            <p role="alert">{libraryError}</p>
            <button
              className="small-btn"
              onClick={() => {
                libraryFailed('')
                retry(attempt + 1)
              }}
            >
              <RefreshCw size={16} /> Try again
            </button>
          </div>
        </main>
      ) : page === 'series' && id && !series && busy ? (
        <LoadingDetails />
      ) : series && 'episodes' in series ? (
        <SeriesView seasonsState={view.seasons} key={series.id} series={series} change={changeProgress} />
      ) : (page === 'title' || page === 'play') && !title && busy ? (
        <LoadingDetails />
      ) : page === 'title' && title ? (
        <Details key={title.id} m={title} change={changeProgress} />
      ) : (
        <Browse
          key={page}
          initialFilters={view.filters}
          saveFilters={saveFilters}
          page={['movies', 'series'].includes(page) ? page : 'home'}
          items={items}
          busy={busy}
          sourceKinds={catalog?.sourceKinds}
          sourceAdded={(kind) => {
            library(
              (current) =>
                current && {
                  ...current,
                  sourceKinds: [...new Set([...current.sourceKinds, kind])],
                },
            )
            retry((n) => n + 1)
          }}
          admin={acc.user.admin}
          change={changeProgress}
        />
      )}
      {searchOpen && (
        <LibrarySearch
          change={changeProgress}
          items={items}
          view={view}
          close={() => {
            view.search = undefined
            showSearch(false)
          }}
        />
      )}
      {(panel === 'account' || accountLink) && (
        <AccountDialog
          key={route}
          data={acc}
          refresh={refresh}
          close={closePanel}
          pairCode={destination === 'pair' ? id || '' : undefined}
        />
      )}
      {panel === 'preferences' && (
        <PreferenceDialog
          cover={items.find((m) => m.cover)?.cover ?? undefined}
          value={acc.prefs}
          close={closePanel}
          save={(prefs) =>
            api('account', { action: 'prefs', prefs })
              .then(refresh)
              .catch((e) => fail(message(e)))
          }
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <Suspense fallback={<LoadingScreen />}>
    <App />
    <PageScrollbar />
  </Suspense>,
)

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // The online player also works in browsers that block service workers.
  })
}
