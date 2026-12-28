import { useCallback, useEffect, useState, useRef, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  Film,
  Fingerprint,
  House,
  KeyRound,
  LoaderCircle,
  LogOut,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Save,
  Server,
  SlidersHorizontal,
  Tv,
  Trash2,
  UserRound,
} from 'lucide-react'
import '@fontsource-variable/dm-sans'
import './style.css'
import './app.css'
import { type Account, type Media, api, art, duration, episode, passkey, message, date } from './api'
import { Brand } from './brand'
import { BusyIcon } from './busy-icon'
import { ActionDialog, Dialog } from './dialog'
import { PairTV } from './pair'
import { Setup } from './setup'
import { LibrarySearch } from './search'
import { Skeleton, useLoadingDelay } from './skeleton'
import { PageScrollbar } from './scrollbar'
import { episodeName, seriesId, titles } from './catalog'
import { SeriesView } from './series'
import { audioLabel, codecLabel, containerLabel, subtitleLabel } from './media-labels'
import { Dropdown } from './dropdown'
import { Mosaic, type Dismiss } from './mosaic'
import { PreferenceDialog } from './preferences'
import { defaultPreferences } from './settings'
const Player = lazy(() => import('./player'))
const Admin = lazy(() => import('./admin'))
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
            if (action !== 'pair') history.replaceState(null, '', '#home')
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
function AccountView({ data, refresh }: { data: Account; refresh: () => void }) {
  useEffect(refresh, [refresh])
  const [err, fail] = useState('')
  const [edit, show] = useState<{
    action: 'rename' | 'label' | 'remove' | 'device' | 'disconnect'
    id: string
    value: string
  }>()
  async function change(action: string, id?: string) {
    fail('')
    try {
      if (action === 'add') await passkey({ add: true })
      else await api('account', { action, id })
      refresh()
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <div className="view-body account">
      <a className="back" href="#home">
        <ArrowLeft size={17} /> Library
      </a>
      <h2>Account</h2>
      {edit && (
        <ActionDialog
          title={
            edit.action === 'rename'
              ? 'Rename account'
              : edit.action === 'label'
                ? 'Rename passkey'
                : edit.action === 'device'
                  ? 'Rename TV'
                  : edit.action === 'disconnect'
                    ? 'Disconnect TV?'
                    : 'Remove passkey?'
          }
          action={edit.action === 'remove' ? 'Remove' : edit.action === 'disconnect' ? 'Disconnect' : 'Save'}
          icon={edit.action === 'remove' ? Trash2 : edit.action === 'disconnect' ? LogOut : Save}
          field={
            edit.action === 'remove' || edit.action === 'disconnect'
              ? undefined
              : edit.action === 'rename'
                ? { label: 'Username', value: edit.value, min: 2, max: 40 }
                : {
                    label: edit.action === 'device' ? 'TV name' : 'Passkey name',
                    value: edit.value,
                    min: 1,
                    max: 79,
                  }
          }
          close={() => show(undefined)}
          submit={async (name) => {
            await api('account', {
              action: edit.action === 'disconnect' ? 'revoke' : edit.action,
              id: edit.id,
              name,
            })
            refresh()
          }}
        >
          {edit.action === 'disconnect' && (
            <p>Playback on “{edit.value}” will stop. You can pair it again later.</p>
          )}
          {edit.action === 'remove' && <p>You won’t be able to sign in with “{edit.value}” anymore.</p>}
        </ActionDialog>
      )}
      {err && <p role="alert">{err}</p>}
      <div className="line">
        <strong>{data.user.name}</strong>
        <button
          className="small-btn"
          onClick={() => show({ action: 'rename', id: '', value: data.user.name })}
        >
          <Pencil size={16} /> Rename
        </button>
      </div>
      <h3>Passkeys</h3>
      {data.keys.map(([id, label, time]) => (
        <div className="line" key={id}>
          <div>
            {label}
            <small>Added {date(time)}</small>
          </div>
          <button className="small-btn" onClick={() => show({ action: 'label', id, value: label })}>
            <Pencil size={16} /> Rename
          </button>
          <button
            className="small-btn"
            disabled={data.keys.length < 2}
            onClick={() => show({ action: 'remove', id, value: label })}
          >
            <Trash2 size={16} /> Remove
          </button>
        </div>
      ))}
      <button className="small-btn" onClick={() => change('add')}>
        <KeyRound size={16} /> Add passkey
      </button>
      <h3>Connected TVs</h3>
      {data.devices?.map(([id, label, expiry]) => (
        <div className="line" key={id}>
          <div>
            {label}
            <small>Expires {date(expiry)}</small>
          </div>
          <button className="small-btn" onClick={() => show({ action: 'device', id, value: label })}>
            <Pencil size={16} /> Rename
          </button>
          <button className="small-btn" onClick={() => show({ action: 'disconnect', id, value: label })}>
            <LogOut size={16} /> Disconnect
          </button>
        </div>
      ))}
      <a className="small-btn" href="#pair">
        <Tv size={16} /> Connect a TV
      </a>
      <h3>Signed-in devices</h3>
      {data.sessions.map(([id, label, expiry]) => (
        <div className="line" key={id}>
          <div>
            {id === data.current ? 'This device' : 'Browser'}
            <small>{label}</small>
            <small>Expires {date(expiry)}</small>
          </div>
          <button className="small-btn" onClick={() => change('revoke', id)}>
            <LogOut size={16} /> Sign out
          </button>
        </div>
      ))}
    </div>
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
function Tracks({ label, values }: { label: string; values: string[] }) {
  const [open, show] = useState(false)
  const limit = 2
  if (!values.length) return 'None'
  return (
    <>
      {values.slice(0, limit).join(', ')}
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
    Video: m.width + ' × ' + m.height + ' · ' + codecLabel(m.video) + ' · ' + containerLabel(m.container),
    Bitrate: (m.bitrate / 1e6).toFixed(1) + ' Mbps',
    Audio: <Tracks label="Audio" values={m.audio.map(audioLabel)} />,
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
  items,
  busy,
  admin,
  dismiss,
}: {
  page: string
  items: Media[]
  busy: boolean
  admin: boolean
  dismiss: Dismiss
}) {
  const [genre, filter] = useState('All genres'),
    [order, sort] = useState('Recently added')
  const series = page === 'series',
    home = page === 'home'
  const active = items.filter((m) => m.position > 0 && !m.dismissed).sort((a, b) => b.updated - a.updated)
  const all = titles(items.filter((m) => home || series === (m.episode !== null)))
  const loading = busy && !items.length
  const genres = Array.from(new Set(all.flatMap((m) => m.genres))).sort()
  const sorted = all
    .filter((m) => genre === 'All genres' || m.genres.includes(genre))
    .sort((a, b) =>
      order === 'Title'
        ? a.title.localeCompare(b.title)
        : order === 'Release year'
          ? (b.year || 0) - (a.year || 0)
          : b.added - a.added,
    )
  return (
    <main className="view-body library-content">
      {home ? (
        <Mosaic heading="Continue watching" items={active} dismiss={dismiss} />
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
                onChange={filter}
              />
              <Dropdown
                label="Sort by"
                value={order}
                options={['Recently added', 'Title', 'Release year']}
                onChange={sort}
              />
            </div>
          )}
        </div>
      )}
      {loading ? (
        <LoadingMosaic home={home} />
      ) : (
        <Mosaic items={home ? all.slice(0, 12) : sorted} heading={home ? 'Recently added' : undefined} />
      )}
      {!loading && !sorted.length && (
        <div className="empty">
          <Clapperboard />
          <h2>{home ? 'Your library is empty' : 'No titles found'}</h2>
          {admin && <a href="#admin/jobs">View library jobs</a>}
        </div>
      )}
    </main>
  )
}
function Details({ m }: { m: Media }) {
  const isEpisode = m.episode !== null
  const [expanded, expand] = useState(false)
  return (
    <main className={isEpisode ? 'movie-view episode-view' : 'movie-view'}>
      <section className="hero">
        <div className="backdrop">{m.art && <img src={art(m)} alt="" />}</div>
        <div className="feature">
          <h1>{isEpisode ? episodeName(m) : m.title}</h1>
          {isEpisode && (
            <a className="series-link" href={'#series/' + seriesId(m)}>
              {m.title}
              <ChevronRight size={18} />
            </a>
          )}
          <div className="meta">
            {[episode(m), m.year, duration(m.duration), ...m.genres].filter(Boolean).join(' · ')}
            {m.hdr && <span className="hdr">HDR</span>}
          </div>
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
            <a className="button primary" href={'#play/' + m.id}>
              <Play fill="currentColor" size={18} />
              {m.position ? 'Resume' : m.episode !== null ? 'Play episode' : 'Play movie'}
            </a>
            {m.position > 0 && (
              <a className="button glass" href={'#play/' + m.id + '/start'}>
                <RotateCcw size={18} />
                Restart
              </a>
            )}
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
    [route, navigate] = useState(location.hash.slice(1) || 'home'),
    [catalog, library] = useState<{ items: Media[]; busy: boolean }>(),
    [libraryError, libraryFailed] = useState(''),
    [attempt, retry] = useState(0),
    [error, fail] = useState('')
  const [prefs, preferences] = useState(false),
    [menu, open] = useState(false),
    [searchOpen, showSearch] = useState(false)
  const profile = useRef<HTMLDivElement>(null)
  const [page, id, start] = route.split('/')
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
      showSearch(false)
      window.scrollTo(0, 0)
    }
    const exit = () => {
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
  }, [refresh])
  useEffect(() => {
    if (!acc) return
    let valid = true
    let timer: number
    async function load() {
      try {
        const result = await api<{ items: Media[]; busy: boolean }>('library')
        if (!valid) return
        library(result)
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
  }, [acc, route, attempt])
  async function dismiss(media: string) {
    try {
      fail('')
      await Promise.all([
        api('library/dismiss', { media }),
        new Promise((resolve) =>
          setTimeout(resolve, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160),
        ),
      ])
      library(
        (current) =>
          current && {
            ...current,
            items: current.items.map((item) => (item.id === media ? { ...item, dismissed: true } : item)),
          },
      )
      // Invalidate any poll that started before the dismissal.
      retry((n) => n + 1)
      return true
    } catch (e) {
      fail(message(e))
      return false
    }
  }
  const title = items.find((m) => m.id === id)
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
  if (page === 'pair') return <PairTV name={acc.user.name} initial={id} key={route} />
  if (page === 'admin' && acc.user.admin) return <Admin page={id || 'activity'} user={acc.user.id} />
  if (page === 'play' && title)
    return (
      <Player key={title.id} m={title} prefs={acc.prefs} restart={start === 'start'} admin={acc.user.admin} />
    )
  return (
    <div className="library-view">
      <header className={page === 'title' && title?.art ? 'over-art' : 'solid'}>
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
                <a className="profile-link" href="#account">
                  <UserRound size={18} /> Account
                </a>
                <button
                  className="profile-link"
                  onClick={() => {
                    open(false)
                    preferences(true)
                  }}
                >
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
      {page === 'account' ? (
        <AccountView data={acc} refresh={refresh} />
      ) : libraryError && !items.length ? (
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
        <SeriesView series={series} />
      ) : (page === 'title' || page === 'play') && !title && busy ? (
        <LoadingDetails />
      ) : page === 'title' && title ? (
        <Details key={title.id} m={title} />
      ) : (
        <Browse
          key={page}
          page={['movies', 'series'].includes(page) ? page : 'home'}
          items={items}
          busy={busy}
          admin={acc.user.admin}
          dismiss={dismiss}
        />
      )}
      {searchOpen && <LibrarySearch items={items} close={() => showSearch(false)} />}
      {prefs && (
        <PreferenceDialog
          cover={items.find((m) => m.art) ? art(items.find((m) => m.art)!) : undefined}
          value={acc.prefs}
          close={() => preferences(false)}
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
