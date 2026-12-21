import { createContext, useContext, useState, useRef, useEffect, type ReactNode } from 'react'
import {
  Check,
  FlaskConical,
  X,
  RotateCcw,
  Server,
  Film,
  CloudOff,
  CircleAlert,
  LoaderCircle,
} from 'lucide-react'
import { Dropdown } from './dropdown'
import { machines } from './samples'
import { useSetting } from './settings'
import './simulation.css'

const groups = {
  Playback: {
    startup: 'Starting video',
    seeking: 'Seeking',
    buffering: 'Buffering',
    stalled: 'Stalled playback',
    slow: 'Slow connection',
    fallback: 'Encoder fallback',
    captions: 'Subtitles unavailable',
    missing: 'Missing file',
    corrupt: 'Corrupt file',
    unsupported: 'Unsupported format',
    blocked: 'No enabled encoder',
    failed: 'Transcoder failure',
    connection: 'Connection lost',
    expired: 'Session expired',
  },
  Library: {
    libraryLoading: 'Loading library',
    empty: 'Empty library',
    offline: 'Offline',
    request: 'Request failed',
  },
  Search: { searchLoading: 'Loading results', noResults: 'No results', searchFailed: 'Search failed' },
  Title: { titleLoading: 'Loading title', noArt: 'Missing artwork', unavailable: 'Unavailable file' },
}
type Group = keyof typeof groups
export type Scenario = { [G in Group]: keyof (typeof groups)[G] }[Group] | ''
export function isSearchScene(scene: Scenario) {
  return scene in groups.Search
}
const initial = {
  scene: '' as Scenario,
  machine: machines[0],
  open: () => {},
  reset: () => {},
}
const Context = createContext(initial)
export const useSimulation = () => useContext(Context)

export function Simulation({ children }: { children: ReactNode }) {
  const [node, pick] = useSetting('node', machines[0].name)
  const machine = machines.find((m) => m.name === node) ?? machines[0]
  const [active, set] = useState<{ target: string; scene: Scenario }>()
  const [group, select] = useState<Group>('Playback')
  const dialog = useRef<HTMLDialogElement>(null)
  function reset() {
    set(undefined)
  }
  function open() {
    const view = location.hash.slice(1).split('/')[0]
    select(
      active
        ? (Object.keys(groups) as Group[]).find((g) => active.scene in groups[g])!
        : document.querySelector('.search-popup')
          ? 'Search'
          : view === 'title'
            ? 'Title'
            : ['home', 'movies', 'series', ''].includes(view)
              ? 'Library'
              : 'Playback',
    )
    dialog.current?.showModal()
    dialog.current?.scrollTo(0, 0)
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.key.toLowerCase() !== 's' ||
        !e.shiftKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target instanceof HTMLInputElement && e.target.type !== 'range')
      )
        return
      if (document.querySelector('.preferences,.range-dialog')) return
      e.preventDefault()
      if (dialog.current?.open) dialog.current.close()
      else open()
    }
    function clear() {
      set((v) => (v?.target === location.hash ? v : undefined))
    }
    window.addEventListener('keydown', key)
    window.addEventListener('hashchange', clear)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('hashchange', clear)
    }
  })
  function simulate(scene: Scenario) {
    const [page, id] = location.hash.slice(1).split('/')
    const title = ['title', 'play'].includes(page) && id ? id : 'dune'
    const target =
      group === 'Playback'
        ? '#play/' + title
        : group === 'Title'
          ? '#title/' + title
          : group === 'Search' && ['home', 'movies', 'series', 'title'].includes(page)
            ? location.hash
            : group === 'Library' && ['movies', 'series'].includes(page)
              ? location.hash
              : '#home'
    dialog.current?.close()
    if (group !== 'Search') document.querySelector<HTMLDialogElement>('.search-popup')?.close()
    set({ target, scene })
    if (location.hash !== target) location.hash = target
  }
  return (
    <Context.Provider value={{ scene: active?.scene ?? '', machine, open, reset }}>
      {children}
      <dialog
        aria-label="Simulation controls"
        ref={dialog}
        className="sim-drawer"
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close()
        }}
      >
        <div>
          <div className="sim-heading">
            <FlaskConical size={20} />
            <h2>Simulation</h2>
            <kbd>Shift S</kbd>
            <button
              className="icon-btn"
              aria-label="Close simulation"
              onClick={() => dialog.current?.close()}
            >
              <X size={20} />
            </button>
          </div>
          <div className="sim-machine">
            <div>
              <strong>Preview machine</strong>
              <small>{machine.hardware.join(' + ')} · CPU</small>
            </div>
            <Dropdown
              label="Preview machine"
              options={machines.map((m) => m.name)}
              icon={<Server size={15} />}
              value={node}
              onChange={pick}
            />
          </div>
          <h3>Preview a state</h3>
          <div className="switcher">
            {(Object.keys(groups) as Group[]).map((g) => (
              <button key={g} aria-pressed={group === g} onClick={() => select(g)}>
                {g}
              </button>
            ))}
          </div>
          <div className="sim-list">
            {Object.entries(groups[group]).map(([id, label], i) => (
              <div key={id}>
                {group === 'Playback' && [0, 4, 7].includes(i) && (
                  <small>{i === 0 ? 'Loading' : i === 4 ? 'Warnings' : 'Errors'}</small>
                )}
                <button aria-pressed={id === active?.scene} onClick={() => simulate(id as Scenario)}>
                  {label}
                  {id === active?.scene && <Check size={16} />}
                </button>
              </div>
            ))}
          </div>
          <div className="sim-bottom">
            <button
              className="admin-button"
              disabled={!active}
              onClick={() => {
                reset()
                dialog.current?.close()
              }}
            >
              <RotateCcw size={15} />
              Reset scenario
            </button>
          </div>
        </div>
      </dialog>
    </Context.Provider>
  )
}

export function SimulatorButton() {
  const { open, scene } = useSimulation()
  return (
    <button
      aria-label="Simulation controls"
      aria-keyshortcuts="Shift+S"
      className={'icon-btn sim-trigger' + (scene ? ' active' : '')}
      title="Simulation controls (Shift S)"
      onClick={open}
    >
      <FlaskConical size={18} />
    </button>
  )
}

export function LibraryState({ children }: { children: ReactNode }) {
  const { scene, reset } = useSimulation()
  if (scene === 'libraryLoading' || scene === 'titleLoading')
    return (
      <div
        className="view-body skeleton"
        role="status"
        aria-label={scene === 'libraryLoading' ? 'Loading library' : 'Loading title'}
      >
        {scene === 'titleLoading' ? (
          <div className="skeleton-title">
            <i />
            <i />
            <i />
            <i />
          </div>
        ) : (
          [1, 2].map((n) => (
            <div key={n}>
              <i />
              <div className="mosaic-grid">
                {Array.from({ length: 6 }, (_, i) => (
                  <article key={i}>
                    <i className="mosaic-photo" />
                  </article>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    )
  if (scene !== 'empty' && scene !== 'offline' && scene !== 'request') return children
  return (
    <div className="library-state" role="status">
      {scene === 'empty' ? <Film /> : scene === 'offline' ? <CloudOff /> : <CircleAlert />}
      <h2>
        {scene === 'empty'
          ? 'Your library is empty'
          : scene === 'offline'
            ? 'You’re offline'
            : 'Couldn’t load your library'}
      </h2>
      <p>
        {scene === 'empty'
          ? 'Scan your media folders to find movies and series.'
          : scene === 'offline'
            ? 'Check your connection to the home network and try again.'
            : 'The server didn’t respond. Try again in a moment.'}
      </p>
      <button className="button primary" onClick={reset}>
        {scene === 'empty' ? 'Scan library' : 'Retry'}
      </button>
    </div>
  )
}

export function SearchState({ children, clear }: { children: ReactNode; clear: () => void }) {
  const { scene, reset } = useSimulation()
  if (scene === 'searchLoading')
    return (
      <p role="status">
        <LoaderCircle className="spin" size={18} /> Searching your library…
      </p>
    )
  if (scene === 'searchFailed')
    return (
      <p role="alert">
        Couldn’t reach the search service. <button onClick={reset}>Retry</button>
      </p>
    )
  if (scene === 'noResults')
    return (
      <p>
        No matches in your library. <button onClick={clear}>Clear search</button>
      </p>
    )
  return children
}
