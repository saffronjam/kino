import {
  Fragment,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ArrowUp,
  Check,
  CircleCheck,
  ChevronRight,
  Film,
  Folder,
  FolderOpen,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
  Tv,
} from 'lucide-react'
import { api, message, type SourceKind } from './api'
import { Dialog } from './dialog'
import { AdminTable } from './admin-table'
import { BusyIcon } from './busy-icon'
import './sources.css'

export type Source = { path: string; kind: SourceKind }
const kinds = { movies: 'Movies', series: 'Series' }
const within = (path: string, parent: string) => !parent || path === parent || path.startsWith(parent + '/')

type Listing = { sources: Source[]; folders: string[] }
type PickerProps = {
  initialKind: SourceKind
  initialPath?: string
  close: () => void
  save: (source: Source) => Promise<void>
}

export function FolderPicker({ initialKind, initialPath, close, save }: PickerProps) {
  const [path, browse] = useState(initialPath ?? '')
  const [kind, pick] = useState(initialKind)
  const [folders, setFolders] = useState<string[]>()
  // Paint the first few screens while React prepares the rest of a large directory.
  const firstBatch = 24
  const largeList = folders && folders.length > firstBatch ? folders : undefined
  const deferred = useDeferredValue(largeList)
  const rows = largeList && deferred !== largeList ? largeList.slice(0, firstBatch) : folders
  const [sources, setSources] = useState<Source[]>([])
  const [error, fail] = useState('')
  const [saving, wait] = useState(false)
  const [saveError, setSaveError] = useState('')
  const location = useRef<HTMLElement>(null)
  const breadcrumbs = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const previousLeft = useRef<number | null>(null)
  useLayoutEffect(() => {
    const trail = breadcrumbs.current!
    const header = location.current!
    const line = row.current!
    const fade = () => trail.toggleAttribute('data-scrolled', trail.scrollLeft > 0)
    const reveal = () => {
      const overflow = trail.scrollWidth > trail.clientWidth
      // Overlay scrollbars take no layout space but still need room below the text.
      const space = overflow ? Math.max(6, trail.offsetHeight - trail.clientHeight) : 0
      header.style.setProperty('--scrollbar-space', space + 'px')
      trail.scrollLeft = trail.scrollWidth
      fade()
    }
    reveal()
    // Removing a folder clamps scrollLeft immediately. Move the text from its
    // last visible position while the scrollbar already has its final bounds.
    const from = previousLeft.current
    previousLeft.current = null
    const shift = from === null ? 0 : from - line.getBoundingClientRect().left
    const motion =
      shift && !matchMedia('(prefers-reduced-motion: reduce)').matches
        ? line.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], {
            duration: 240,
            easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)',
          })
        : undefined
    trail.addEventListener('scroll', fade)
    const observer = new ResizeObserver(reveal)
    observer.observe(trail, { box: 'border-box' })
    return () => {
      motion?.cancel()
      observer.disconnect()
      trail.removeEventListener('scroll', fade)
    }
  }, [path])
  useEffect(() => {
    let current = true
    api<Listing>('admin', { action: 'folders', id: path })
      .then((r) => {
        if (!current) return
        setFolders(r.folders)
        setSources(r.sources)
      })
      .catch((e) => {
        if (current) fail(message(e))
      })
    return () => {
      current = false
    }
  }, [path])
  function open(next: string) {
    previousLeft.current = row.current!.getBoundingClientRect().left
    fail('')
    setSaveError('')
    setFolders(undefined)
    browse(next)
    location.current?.focus()
  }
  async function submit() {
    wait(true)
    setSaveError('')
    try {
      await save({ path, kind })
      close()
    } catch (e) {
      setSaveError(message(e))
      wait(false)
    }
  }
  const parts = path ? path.split('/') : []
  const others = sources.filter((s) => s.path !== initialPath)
  const loading = !folders && !error
  const conflict = others.some((s) => within(s.path, path) || within(path, s.path))
  return (
    <Dialog
      className="folder-picker"
      title={initialPath !== undefined ? 'Edit folder' : 'Add folder'}
      close={close}
    >
      <div className="folder-types" role="group" aria-label="Library type">
        <button disabled={saving} aria-pressed={kind === 'movies'} onClick={() => pick('movies')}>
          <Film size={18} /> Movies
        </button>
        <button disabled={saving} aria-pressed={kind === 'series'} onClick={() => pick('series')}>
          <Tv size={18} /> Series
        </button>
      </div>
      <div className="folder-browser">
        <nav ref={location} className="folder-location" tabIndex={-1} aria-label="Folder path">
          <button
            className="icon-btn folder-up"
            disabled={!path || saving}
            aria-hidden={!path}
            aria-label="Up one folder"
            onClick={() => open(parts.slice(0, -1).join('/'))}
          >
            <FolderOpen size={19} />
            <ArrowUp size={18} />
          </button>
          <div ref={breadcrumbs} className="folder-path" aria-live="polite">
            <div className="folder-track">
              <div ref={row} className="folder-crumbs">
                {path ? (
                  <button aria-label="Media root" disabled={saving} onClick={() => open('')}>
                    /
                  </button>
                ) : (
                  <span aria-current="location">/</span>
                )}
                {parts.map((part, i) => {
                  const parent = parts.slice(0, i + 1).join('/')
                  return (
                    <Fragment key={parent}>
                      {i > 0 && <span aria-hidden="true">/</span>}
                      {i === parts.length - 1 ? (
                        <span aria-current="location">{part}</span>
                      ) : (
                        <button disabled={saving} onClick={() => open(parent)}>
                          {part}
                        </button>
                      )}
                    </Fragment>
                  )
                })}
              </div>
            </div>
          </div>
        </nav>
        <div className="folder-children" key={path} aria-busy={loading}>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            rows?.map((name) => {
              const next = path ? path + '/' + name : name
              const included = others.some((s) => within(next, s.path))
              return (
                <button key={name} disabled={included || saving} onClick={() => open(next)}>
                  <Folder size={18} />
                  <span>{name}</span>
                  {included ? <Check aria-label="Already included" size={17} /> : <ChevronRight size={17} />}
                </button>
              )
            })
          )}
        </div>
      </div>
      {saveError && <small role="alert">{saveError}</small>}
      {conflict && <small>Choose a folder that doesn’t overlap another source.</small>}
      <button
        className="button primary"
        disabled={!folders || conflict || saving}
        data-loading={loading && !conflict}
        aria-busy={saving}
        onClick={submit}
      >
        <BusyIcon icon={Check} size={18} /> Use folder
      </button>
    </Dialog>
  )
}

type Issue = { path: string; message: string }
type Reports = Record<string, { issues: Issue[] }>

export function useSourceHealth(saved: Source[] = []) {
  const [reports, setReports] = useState<Reports>()
  const [failed, setFailed] = useState(false)
  const paths = JSON.stringify(saved.map((s) => s.path))
  useEffect(() => {
    if (paths === '[]') return
    let active = true
    let checking = false
    let timer: number
    async function check() {
      if (checking || document.hidden) return
      window.clearTimeout(timer)
      checking = true
      try {
        const next = await api<Reports>('admin', { action: 'source-health' })
        if (active) {
          setReports(next)
          setFailed(false)
        }
      } catch {
        if (active) setFailed(true)
      } finally {
        checking = false
        if (active) timer = window.setTimeout(check, 3000)
      }
    }
    void check()
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [paths])
  const warning = saved.some(({ path }) => failed || !!reports?.[path]?.issues.length)
  return { reports, failed, warning }
}

function SourceHealth({ path, issues, failed }: { path: string; issues?: Issue[]; failed: boolean }) {
  const [open, show] = useState(false)
  const warning = failed || !!issues?.length
  const label = failed ? 'Check unavailable' : !issues ? 'Checking' : warning ? 'View issues' : 'Healthy'
  return (
    <td className="source-health" data-label="Health">
      <button
        className={'icon-btn ' + (warning ? 'warning' : issues ? 'positive' : 'subtle')}
        aria-label={label + ' for /' + path}
        onClick={() => show(true)}
      >
        {warning ? (
          <TriangleAlert size={20} />
        ) : issues ? (
          <CircleCheck size={20} />
        ) : (
          <LoaderCircle className="spin" size={18} />
        )}
      </button>
      {open && (
        <Dialog className="source-report" title="Source health" close={() => show(false)}>
          <small>/{path}</small>
          <div aria-live="polite">
            {failed ? (
              <p role="alert">Couldn’t check this folder. Retrying…</p>
            ) : !issues ? (
              <p>Checking folder…</p>
            ) : issues.length ? (
              <ul>
                {issues.map((issue) => (
                  <li key={issue.path}>
                    <TriangleAlert size={18} />
                    <div>
                      /{issue.path}
                      <small>{issue.message}</small>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                <CircleCheck size={20} /> No issues found
              </p>
            )}
          </div>
        </Dialog>
      )}
    </td>
  )
}

export function LibrarySources({
  saved,
  health,
  save,
  scan,
  title,
}: {
  saved: Source[]
  health: ReturnType<typeof useSourceHealth>
  save: (sources: Source[]) => Promise<void>
  scan: (path: string, disabled: boolean) => ReactNode
  title: string
}) {
  const [picker, show] = useState<Source | null>()
  const { reports, failed } = health
  const [removing, setRemoving] = useState<string>()
  const [error, fail] = useState('')
  const busy = removing !== undefined
  function open(source: Source | null) {
    fail('')
    show(source)
  }
  async function remove(path: string) {
    setRemoving(path)
    fail('')
    try {
      await save(saved.filter((s) => s.path !== path))
    } catch (e) {
      fail(message(e))
    } finally {
      setRemoving(undefined)
    }
  }
  return (
    <>
      <AdminTable
        title={title}
        actions={
          <button className="admin-button" disabled={busy} onClick={() => open(null)}>
            <Plus size={16} /> Add folder
          </button>
        }
        columns={['Health', 'Folder', 'Type', 'Actions']}
        empty={!saved.length ? 'No folders added' : undefined}
      >
        {saved.map(({ path, kind }) => (
          <tr key={path}>
            <SourceHealth path={path} issues={reports?.[path]?.issues} failed={failed} />
            <td>
              <strong>/{path}</strong>
            </td>
            <td>
              <span className="cell-label">
                {kind === 'movies' ? <Film size={17} /> : <Tv size={17} />}
                {kinds[kind]}
              </span>
            </td>
            <td>
              <div className="cell-actions">
                {scan(path, busy)}
                <button className="admin-button" disabled={busy} onClick={() => open({ path, kind })}>
                  <Pencil size={15} /> Edit
                </button>
                <button
                  className="admin-button"
                  disabled={busy}
                  aria-busy={removing === path}
                  onClick={() => remove(path)}
                >
                  <BusyIcon icon={Trash2} size={15} /> Remove
                </button>
              </div>
            </td>
          </tr>
        ))}
      </AdminTable>
      {error && <p role="alert">{error}</p>}
      {picker !== undefined && (
        <FolderPicker
          initialPath={picker?.path}
          initialKind={picker?.kind ?? 'movies'}
          close={() => show(undefined)}
          save={(source) =>
            save(picker ? saved.map((s) => (s.path === picker.path ? source : s)) : [...saved, source])
          }
        />
      )}
    </>
  )
}
