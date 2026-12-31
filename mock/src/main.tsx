import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Server,
  ChevronRight,
  ArrowLeft,
  Settings2,
  ChevronDown,
  Film,
  House,
  MonitorPlay,
  Search,
  X,
} from 'lucide-react'
import '@fontsource-variable/dm-sans/index.css'
import './style.css'
import { library, findTitle, art, originalProgress, type Progress, type Title } from './catalog'
import { Details, Catalog } from './browse'
import { Player } from './player'
import {
  Simulation,
  SimulatorButton,
  LibraryState,
  SearchState,
  useSimulation,
  isSearchScene,
} from './simulation'
import { ActivityPage } from './activity'

import { PreferenceDialog } from './preferences'
import { useSetting, defaultPreferences, type Preferences } from './settings'
export type Viewer = Preferences & { progress: Progress }
const tabs = [
  ['home', 'Home', House],
  ['movies', 'Movies', Film],
  ['series', 'Series', MonitorPlay],
] as const
const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
export function back() {
  if (history.state?.kino) history.back()
  else location.hash = 'home'
}

function SearchBox({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const { scene, reset } = useSimulation()
  const [term, set] = useState('')
  const simulated = isSearchScene(scene)
  const results = library.filter((t) =>
    normalize([t.name, t.cast, t.credits, t.genres, t.year].join(' ')).includes(normalize(term.trim())),
  )
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="search-popup"
      onClose={close}
      aria-label="Search library"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <label>
          <Search />
          <input
            autoFocus
            type="search"
            value={scene === 'noResults' ? 'Unlisted' : term}
            onChange={(e) => {
              if (simulated) reset()
              set(e.target.value)
            }}
            placeholder="Search titles, people, genres…"
            aria-label="Search library"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !simulated && results.length) {
                location.hash = 'title/' + results[0].id
                close()
              }
            }}
          />
          <SimulatorButton />
          <button className="icon-btn" onClick={close} aria-label="Close search">
            <X />
          </button>
        </label>
        <div className="search-results">
          <SearchState
            clear={() => {
              reset()
              set('')
            }}
          >
            {!term.trim() && <small>From your library</small>}
            {results.map((t) => (
              <a key={t.id} href={'#title/' + t.id} onClick={close}>
                <img src={art(t, 'poster')} alt="" />
                <span>
                  {t.name}
                  <small>
                    {t.year}&emsp;{t.episode ? 'Series' : 'Movie'}&emsp;{t.genres}
                  </small>
                </span>
              </a>
            ))}
            {!results.length && <p>No matches for “{term}”. Try a title, actor or director.</p>}
          </SearchState>
        </div>
      </div>
    </dialog>
  )
}

function Header({
  page,
  preferences,
  save,
}: {
  page: string
  preferences: Preferences
  save: (v: Preferences) => void
}) {
  const { scene, reset } = useSimulation()
  const simulatedSearch = isSearchScene(scene)
  const [dialog, openPreferences] = useState(false)
  const [search, showSearch] = useState(false)
  useEffect(() => {
    if (simulatedSearch) showSearch(true)
  }, [simulatedSearch])
  const [menu, showMenu] = useState(false)
  const [stuck, setStuck] = useState(window.scrollY > 35)
  const profile = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector('.sim-drawer[open]')) return
      if (e.key === 'Escape') showMenu(false)
      if (e.key === '/' && !search && !dialog) {
        e.preventDefault()
        showSearch(true)
        showMenu(false)
      }
    }
    function click(e: MouseEvent) {
      if (!profile.current?.contains(e.target as Node)) showMenu(false)
    }
    function scroll() {
      setStuck(window.scrollY > 35)
    }
    document.addEventListener('keydown', key)
    document.addEventListener('click', click)
    window.addEventListener('scroll', scroll)
    scroll()
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('click', click)
      window.removeEventListener('scroll', scroll)
    }
  }, [search, dialog])
  const tab = ([id, label, Icon]: (typeof tabs)[number]) => (
    <a
      key={id}
      href={'#' + id}
      aria-current={page === id ? 'page' : undefined}
      className={'nav-link ' + id}
      onClick={() => {
        if (page === id) window.scrollTo(0, 0)
      }}
    >
      <Icon size={20} />
      {label}
    </a>
  )
  return (
    <header className={stuck || page !== 'title' ? 'solid' : ''}>
      <a href="#home" aria-label="Kino home" className="brand">
        <img src="/mark.svg" alt="" />
        Kino
      </a>
      <nav aria-label="Library">{tabs.map(tab)}</nav>
      <div className="tools">
        <SimulatorButton />
        <button
          className="icon-btn search-btn"
          onClick={() => showSearch(true)}
          aria-label="Search"
          aria-keyshortcuts="/"
        >
          <Search size={22} />
        </button>
        <div className="profile" ref={profile}>
          <button
            className="avatar"
            aria-label="Profile and preferences"
            onClick={() => showMenu(!menu)}
            aria-expanded={menu}
          >
            <img src="/profile.svg" alt="Emil" />
            <ChevronDown size={15} />
          </button>
          {menu && (
            <div className="popup profile-menu">
              <div className="user">
                <img src="/profile.svg" alt="" />
                <div>
                  Emil<small>Home library</small>
                </div>
              </div>
              <button
                className="profile-link"
                onClick={() => {
                  showMenu(false)
                  openPreferences(true)
                }}
              >
                <Settings2 size={17} />
                Preferences
                <ChevronRight size={16} />
              </button>
              <a className="profile-link" href="#admin/activity">
                <Server size={17} />
                Administration
                <ChevronRight size={16} />
              </a>
            </div>
          )}
        </div>
      </div>
      {dialog && (
        <PreferenceDialog
          value={preferences}
          save={save}
          close={() => {
            openPreferences(false)
            profile.current?.querySelector('button')?.focus()
          }}
        />
      )}
      {(search || simulatedSearch) && (
        <SearchBox
          close={() => {
            showSearch(false)
            if (simulatedSearch) reset()
          }}
        />
      )}
    </header>
  )
}

const getRoute = () => location.hash.slice(1) || 'home'

function App() {
  const { machine } = useSimulation()
  const [route, setRoute] = useState(getRoute)
  const [progress, setProgress] = useSetting<Progress>('progress', originalProgress)
  const [saved, savePreferences] = useSetting('preferences', defaultPreferences)
  const preferences = { ...defaultPreferences, ...saved }
  const [view, id] = route.split('/')
  const admin = view === 'admin' || view === 'activity'
  const title: Title | undefined = admin ? undefined : findTitle(id)
  const page =
    (view === 'title' || view === 'play') && title ? view : tabs.some(([key]) => key === view) ? view : 'home'
  useEffect(() => {
    const onHash = () => {
      if (!history.state) history.replaceState({ kino: true }, '')
      setRoute(getRoute())
      window.scrollTo(0, 0)
    }
    history.scrollRestoration = 'manual'
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  useEffect(() => {
    document.title =
      (admin ? 'Administration' : title?.name || tabs.find(([key]) => key === page)?.[1] || 'Home') +
      ' - Kino'
  }, [page, title, admin])
  const viewer = { progress, ...preferences }
  function updateTime(key: string, time: number) {
    setProgress((prev) => ({
      [key]: time,
      ...Object.fromEntries(Object.entries(prev).filter(([id]) => id !== key)),
    }))
  }
  if (admin) return <ActivityPage key={machine.name} machine={machine} section={id || 'activity'} />
  if (page === 'play' && title)
    return (
      <Player key={title.id} machine={machine} title={title} viewer={viewer} back={back} save={updateTime} />
    )
  return (
    <div className={page === 'title' ? undefined : 'library-view'}>
      <Header key={'header-' + route} page={page} preferences={preferences} save={savePreferences} />
      <main key={route}>
        <LibraryState>
          {page === 'title' && title ? (
            <>
              <button className="back" onClick={back}>
                <ArrowLeft size={18} />
                Back
              </button>
              <Details
                viewer={viewer}
                title={title}
                restart={() => {
                  updateTime(id, 0)
                  location.hash = 'play/' + id
                }}
              />
            </>
          ) : (
            <Catalog page={page} viewer={viewer} />
          )}
        </LibraryState>
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <Simulation>
    <App />
  </Simulation>,
)
