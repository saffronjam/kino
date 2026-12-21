import { useEffect, useState, useRef, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  ChevronDown,
  Clapperboard,
  Film,
  Fingerprint,
  House,
  KeyRound,
  LoaderCircle,
  LogOut,
  Play,
  RotateCcw,
  Search,
  Server,
  SlidersHorizontal,
  Tv,
  UserRound,
  X,
} from 'lucide-react'
import '@fontsource-variable/dm-sans'
import './style.css'
import './app.css'
import { type Account, type Media, api, art, duration, episode, passkey, message, date } from './api'
import { Brand } from './brand'
import { Dropdown } from './dropdown'
import { PreferenceDialog } from './preferences'
import { defaultPreferences } from './settings'
const Player = lazy(() => import('./player'))
const Admin = lazy(() => import('./admin'))
function SignIn({ route, done }: { route: string; done: () => void }) {
  const [action, token] = route.split('/')
  const join = Boolean(token && ['invite', 'bootstrap', 'recover'].includes(action))
  const [name, set] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const recover = action === 'recover'
  return (
    <main className="signin">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          wait(true)
          fail('')
          try {
            await passkey(join ? { name, token } : { login: true })
            history.replaceState(null, '', '#home')
            done()
          } catch (e) {
            fail(message(e))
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
            Username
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
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? <LoaderCircle className="spin" /> : <Fingerprint />}
          {join ? 'Create passkey' : 'Sign in with passkey'}
        </button>
        {error && <small role="alert">{error}</small>}
      </form>
    </main>
  )
}
function AccountView({ data, refresh }: { data: Account; refresh: () => void }) {
  const [err, fail] = useState('')
  async function change(action: string, id?: string, name?: string | null) {
    if (name === null) return
    try {
      if (action === 'add') await passkey({ add: true })
      else await api('account', { action, id, name })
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
      {err && <p role="alert">{err}</p>}
      <div className="line">
        <strong>{data.user.name}</strong>
        <button
          className="small-btn"
          onClick={() => change('rename', '', prompt('Username', data.user.name))}
        >
          Rename
        </button>
      </div>
      <h3>Passkeys</h3>
      {data.keys.map(([id, label, time]) => (
        <div className="line" key={id}>
          <div>
            {label}
            <small>Added {date(time)}</small>
          </div>
          <button className="small-btn" onClick={() => change('label', id, prompt('Passkey name', label))}>
            Rename
          </button>
          <button
            className="small-btn"
            disabled={data.keys.length < 2}
            onClick={() => confirm('Remove this passkey?') && change('remove', id)}
          >
            Remove
          </button>
        </div>
      ))}
      <button className="small-btn" onClick={() => change('add')}>
        <KeyRound size={16} /> Add passkey
      </button>
      <h3>Signed-in devices</h3>
      {data.sessions.map(([id, label, expiry]) => (
        <div className="line" key={id}>
          <div>
            {id === data.current ? 'This device' : 'Browser'}
            <small>{label}</small>
            <small>Expires {date(expiry)}</small>
          </div>
          <button className="small-btn" onClick={() => change('revoke', id)}>
            Sign out
          </button>
        </div>
      ))}
    </div>
  )
}
function Mosaic({ items, heading }: { items: Media[]; heading?: string }) {
  if (!items.length) return null
  return (
    <section>
      {heading && <h2>{heading}</h2>}
      <div className="mosaic-grid">
        {items.map((m) => (
          <article key={m.id}>
            <a className="mosaic-photo" href={'#title/' + m.id}>
              {m.art && (
                <img alt="" loading="lazy" src={art(m)} onError={(e) => (e.currentTarget.hidden = true)} />
              )}
              <div>
                <strong>{m.title}</strong>
                <small>
                  {[episode(m) || m.year, duration(m.duration - m.position) + (m.position ? ' left' : '')]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
              {m.position > 0 && (
                <span className="progress">
                  <span style={{ width: (100 * m.position) / m.duration + '%' }} />
                </span>
              )}
            </a>
            <a className="view-play" href={'#play/' + m.id} aria-label={'Play ' + m.title}>
              <Play fill="currentColor" />
            </a>
          </article>
        ))}
      </div>
    </section>
  )
}
function Browse({
  page,
  items,
  busy,
  admin,
}: {
  page: string
  items: Media[]
  busy: boolean
  admin: boolean
}) {
  const [genre, filter] = useState('All genres'),
    [order, sort] = useState('Recently added')
  const series = page === 'series',
    home = page === 'home'
  const active = items.filter((m) => m.position > 0).sort((a, b) => b.updated - a.updated)
  const seen = new Set<string>()
  const all = items
    .filter((m) => home || series === (m.episode !== null))
    .filter((m) => {
      if (!m.episode) return true
      if (seen.has(m.title)) return false
      seen.add(m.title)
      return true
    })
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
    <main className="view-body">
      {home ? (
        <Mosaic heading="Continue watching" items={active} />
      ) : (
        <div className="view-head">
          <h1>
            {series ? 'Series' : 'Movies'} <small>{sorted.length}</small>
          </h1>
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
        </div>
      )}
      <Mosaic items={home ? all.slice(0, 12) : sorted} heading={home ? 'Recently added' : undefined} />
      {!sorted.length && (
        <div className="empty">
          <Clapperboard />
          <h2>{busy ? 'Scanning library…' : home ? 'Your library is empty' : 'No titles found'}</h2>
          {admin && <a href="#admin/jobs">View library jobs</a>}
        </div>
      )}
    </main>
  )
}
function Details({ m, items }: { m: Media; items: Media[] }) {
  const episodes = items
    .filter((t) => t.title === m.title && t.episode !== null)
    .sort((a, b) => a.season! - b.season! || a.episode! - b.episode!)
  return (
    <>
      <section className="hero">
        <div className="backdrop">{m.art && <img src={art(m)} alt="" />}</div>
        <div className="feature">
          <h1>{m.title}</h1>
          <div className="meta">
            {[episode(m), m.year, duration(m.duration), ...m.genres].filter(Boolean).join(' · ')}{' '}
            <span className="tags">
              <span>{m.height}p</span>
              {m.hdr && <span>HDR</span>}
            </span>
          </div>
          {m.overview && <p>{m.overview}</p>}
          <div className="actions">
            <a className="button primary" href={'#play/' + m.id}>
              <Play fill="currentColor" size={18} />
              {m.position ? 'Resume' : m.episode ? 'Play episode' : 'Play movie'}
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
        <div className="movie-data">
          <dl>
            <div>
              <dt>Video</dt>
              <dd>
                {m.width} × {m.height} · {m.video.toUpperCase()} · {m.container.toUpperCase()}
              </dd>
            </div>
            <div>
              <dt>Bitrate</dt>
              <dd>{(m.bitrate / 1e6).toFixed(1)} Mbps</dd>
            </div>
          </dl>
          <dl>
            <div>
              <dt>Audio</dt>
              <dd>
                {m.audio
                  .map((t) => [t.language, t.codec, t.channels + ' ch'].filter(Boolean).join(' · '))
                  .join(', ') || 'None'}
              </dd>
            </div>
            <div>
              <dt>Subtitles</dt>
              <dd>{m.subtitles.join(', ') || 'None'}</dd>
            </div>
          </dl>
        </div>
        {episodes.length > 0 && <Mosaic heading="Episodes" items={episodes} />}
      </div>
    </>
  )
}
function App() {
  const [acc, account] = useState<Account | null>(),
    [route, navigate] = useState(location.hash.slice(1) || 'home'),
    [items, library] = useState<Media[]>([]),
    [busy, scanning] = useState(true),
    [error, fail] = useState('')
  const [prefs, preferences] = useState(false),
    [menu, open] = useState(false),
    [query, search] = useState('')
  const popup = useRef<HTMLDialogElement>(null),
    profile = useRef<HTMLDivElement>(null)
  const [page, id, start] = route.split('/')
  function refresh() {
    api<Account>('account', {})
      .then((d) => account({ ...d, prefs: { ...defaultPreferences, ...d.prefs } }))
      .catch((e) => {
        if (message(e) !== 'Sign in again') fail(message(e))
        account(null)
      })
  }
  useEffect(() => {
    const change = () => {
      navigate(location.hash.slice(1) || 'home')
      open(false)
      popup.current?.close()
      window.scrollTo(0, 0)
    }
    const exit = () => {
      account(null)
      library([])
    }
    const dismiss = (e: PointerEvent) => {
      if (!profile.current?.contains(e.target as Node)) open(false)
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('signedout', exit)
    document.addEventListener('pointerdown', dismiss)
    refresh()
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('signedout', exit)
      document.removeEventListener('pointerdown', dismiss)
    }
  }, [])
  useEffect(() => {
    if (!acc) return
    let valid = true
    const load = () =>
      api<{ items: Media[]; busy: boolean }>('library')
        .then((r) => {
          if (valid) {
            library(r.items)
            scanning(r.busy)
          }
        })
        .catch((e) => fail(message(e)))
    load()
    const timer = setInterval(load, busy ? 3000 : 30000)
    return () => {
      valid = false
      clearInterval(timer)
    }
  }, [acc, route, busy])
  const title = items.find((m) => m.id === id)
  if (acc === undefined)
    return (
      <div className="empty">
        <LoaderCircle className="spin" />
      </div>
    )
  if (!acc || ['invite', 'bootstrap', 'recover'].includes(page))
    return (
      <SignIn
        route={route}
        done={() => {
          navigate('home')
          refresh()
        }}
      />
    )
  if (page === 'admin' && acc.user.admin) return <Admin page={id || 'activity'} user={acc.user.id} />
  if (page === 'play' && title)
    return <Player m={title} prefs={acc.prefs} restart={start === 'start'} admin={acc.user.admin} />
  return (
    <div className="library-view">
      <header className="solid">
        <Brand />
        <nav>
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
          <button
            className="icon-btn"
            aria-label="Search"
            onClick={() => {
              search('')
              popup.current?.showModal()
            }}
          >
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
                    library([])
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
      {page === 'account' ? (
        <AccountView data={acc} refresh={refresh} />
      ) : page === 'title' && title ? (
        <Details m={title} items={items} />
      ) : (
        <Browse
          key={page}
          page={['movies', 'series'].includes(page) ? page : 'home'}
          items={items}
          busy={busy}
          admin={acc.user.admin}
        />
      )}
      <dialog ref={popup} className="search-popup" aria-label="Search">
        <label>
          <Search />
          <input
            autoFocus
            placeholder="Search your library"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <button aria-label="Close" onClick={() => popup.current?.close()}>
            <X />
          </button>
        </label>
        <div className="search-results">
          {items
            .filter((m) => m.title.toLowerCase().includes(query.toLowerCase()))
            .slice(0, 14)
            .map((m) => (
              <a key={m.id} onClick={() => popup.current?.close()} href={'#title/' + m.id}>
                {m.art && <img alt="" src={art(m)} />}
                {m.title} {episode(m)}
              </a>
            ))}
        </div>
      </dialog>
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
  <Suspense
    fallback={
      <div className="empty">
        <LoaderCircle className="spin" />
      </div>
    }
  >
    <App />
  </Suspense>,
)
