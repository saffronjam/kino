import { Activity, type ReactNode, useEffect, useLayoutEffect, useState, useRef } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Monitor,
  TriangleAlert,
  CheckCircle2,
  Search,
  AudioLines,
  CircleDashed,
  CirclePause,
  LoaderCircle,
  Smartphone,
} from 'lucide-react'
import { api, message } from './api'
import type { LibraryEntry } from './library-history'
import { useLoadingDelay } from './skeleton'
import { Dropdown } from './dropdown'
import { AdminTable } from './admin-table'
import { ArtworkImage } from './artwork'
import { codecLabel, containerLabel, languageLabel } from './media-labels'
import { issueReason, recoveries } from './playback-issues'
import { localTimestamp, localTime } from './date-time'
import { clock, Facts, PlaybackTitle } from './playback'
import './playback-history.css'

type Summary = {
  id: string
  title: string
  viewer: string
  cover?: string
  device: string
  devices: number
  updated: number
  position: number
  duration: number
  seconds: number
  status: keyof typeof states
  problems: number
}
type DeviceSession = Pick<Summary, 'id' | 'device' | 'updated' | 'seconds' | 'status' | 'problems'> & {
  started: number
}
type EventRow = {
  id: number
  kind: string
  time: number
  position: number
  job?: string
  data: Record<string, string | number | boolean | null>
  settings?: Record<string, string | number | boolean | null>
}
const date = (ms: number) => localTimestamp(ms).slice(0, 16)

function deviceName(device: string) {
  const [name, platform] = device.split(' · ')
  return (
    <span className="view-platform">
      {name}
      {platform && (
        <>
          {' '}
          <span>{platform}</span>
        </>
      )}
    </span>
  )
}

function useHistory<T>(params: object | null) {
  const key = params ? JSON.stringify(params) : ''
  const [result, set] = useState<{ key: string; value: T }>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!key) return
    let current = true,
      timer = 0
    async function load() {
      try {
        const value = await api<T>('admin/history', JSON.parse(key))
        if (current) {
          set({ key, value })
          fail('')
        }
      } catch (e) {
        if (current) fail(message(e))
      }
      if (current) timer = window.setTimeout(load, 3000)
    }
    void load()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [key])
  return { data: result?.value, resultKey: result?.key, pending: result?.key !== key, error }
}
const states = {
  Starting: LoaderCircle,
  Playing: AudioLines,
  Paused: CirclePause,
  'In progress': CircleDashed,
  Completed: CheckCircle2,
  Interrupted: TriangleAlert,
}
function Status({ item }: { item: DeviceSession | Summary }) {
  const Icon = states[item.status]
  return (
    <span className="view-status" data-status={item.status}>
      {item.problems > 0 && item.status !== 'Interrupted' && (
        <TriangleAlert className="warning" size={16} aria-label="Playback problems" />
      )}
      {Icon && <Icon size={16} aria-hidden="true" />}
      {item.status === 'In progress' ? 'Unfinished' : item.status}
    </span>
  )
}
const descriptions: Record<string, string> = {
  prepare: 'Preparation started',
  attach: 'Prepared stream attached',
  play: 'Stream opened',
  assign: 'Worker assigned',
  seek: 'Seek',
  skip_intro: 'Intro skipped',
  next_episode: 'Next episode selected',
  autoplay: 'Automatic episode advance',
  seeked: 'Seek completed',
  waiting: 'Buffering',
  buffered: 'Buffer restored',
  avplay: 'Samsung AVPlay',
  av_audio_track: 'AVPlay audio track',
  av_audio_error: 'AVPlay audio error',
  av_video_error: 'AVPlay video error',
  av_connection_error: 'AVPlay connection error',
  av_stream_error: 'AVPlay stream error',
  av_error: 'AVPlay error',
  av_http: 'AVPlay HTTP status',
  hls_error: 'HLS error',
  progressing: 'Playback advanced',
  html: 'HTML player',
  hls: 'HLS player',
  stop: 'Stopped',
  pause: 'Paused',
  resume: 'Resumed',
  ended: 'Completed',
  suspend: 'Suspended',
  handoff: 'Resumed on another device',
  audio: 'Audio track changed',
  quality: 'Quality changed',
  subtitle: 'Subtitles changed',
  replaced: 'Stream replaced',
  ffmpeg_error: 'FFmpeg error',
  expired: 'Connection lost',
}
const label = (s: string) => descriptions[s] ?? s.charAt(0).toUpperCase() + s.slice(1).replaceAll('_', ' ')
const identifier = (value: string) => <code>{value}</code>
const detailFormats: Record<string, (value: string) => ReactNode> = {
  codec: codecLabel,
  video: codecLabel,
  container: containerLabel,
  language: (value) => languageLabel(value) || 'Unknown',
  worker: identifier,
  encoder: identifier,
}

const eventGroups = [
  ['Playback', ['mode', 'quality', 'auto', 'offset', 'seconds', 'state', 'finished']],
  ['Video', ['container', 'video', 'height', 'copy_video', 'output_height', 'kbps', 'filters', 'encoder']],
  ['Audio', ['audio', 'codec', 'language', 'channels', 'copy_audio']],
  ['Delivery', ['client_buffer', 'server_buffer', 'speed', 'bytes']],
  ['Worker', ['worker_name', 'shared', 'worker', 'job']],
  ['Episode', ['tmdb', 'season', 'episode']],
] as const

function EventFacts({
  event: e,
  recovery,
  problem,
  reason,
}: {
  event: EventRow
  recovery?: string
  problem: boolean
  reason?: string
}) {
  const details: Record<string, ReactNode> = {}
  const fieldsByKey = new Map<string, [string, ReactNode]>()
  if (problem) {
    details.Reason = reason
    if (typeof e.data.code === 'string') details['Error code'] = identifier(e.data.code)
    if (e.data.http_status) details['HTTP status'] = e.data.http_status
    if (typeof e.data.fatal === 'boolean')
      details.Impact = e.data.fatal ? 'Playback interrupted' : 'No stop reported'
    if (reason && e.kind !== 'subtitle_error' && e.kind !== 'heartbeat_error')
      details.Recovery = recovery ?? 'No later playback confirmed'
    if (e.kind === 'av_audio_error') details['Audio output'] = 'Cannot be verified by the player'
  }
  const values: Record<string, string> = {
    seek: 'Target (seconds)',
    skip_intro: 'Target (seconds)',
    playing: 'Buffering (seconds)',
    buffered: 'Buffering (seconds)',
    audio: 'Track',
    subtitle: 'Track',
    subtitle_error: 'Track',
    av_audio_track: 'Track',
    volume: 'Volume',
  }
  const fields: Record<string, string> = {
    elapsed_ms: 'Preparation time',
    ready: 'Ready on play',
    nextEpisode: 'Next episode',
    nextSeason: 'Next season',
    kbps: 'Bitrate',
    http: 'HTTP status',
    seconds: 'Media prepared',
    output_height: 'Output height',
    tmdb: 'TMDB',
    audio: 'Audio stream',
    codec: 'Audio codec',
    video: 'Video codec',
    copy_video: 'Video unchanged',
    auto: 'Automatic quality',
    copy_audio: 'Audio unchanged',
    shared: 'Shared storage',
    value: values[e.kind] ?? 'Value',
  }
  for (const [key, value] of Object.entries({ ...e.settings, ...e.data })) {
    if (
      value == null ||
      value === '' ||
      ['started_ms', 'seq', 'kind', 'position', 'media', 'at', 'tv', 'code', 'fatal', 'http_status'].includes(
        key,
      ) ||
      (key === 'value' && problem && !values[e.kind])
    )
      continue
    const name = fields[key] ?? key[0].toUpperCase() + key.slice(1).replaceAll('_', ' ')
    if (typeof value === 'string') {
      fieldsByKey.set(key, [name, detailFormats[key]?.(value) ?? value])
      continue
    }
    const unit =
      (
        {
          elapsed_ms: ' ms',
          server_buffer: ' s',
          client_buffer: ' s',
          speed: '×',
          kbps: ' kbps',
          offset: ' s',
          seconds: ' s',
        } as Record<string, string>
      )[key] ?? ''
    fieldsByKey.set(key, [
      name,
      typeof value === 'boolean' ? (value ? 'Yes' : 'No') : Math.round(value * 100) / 100 + unit,
    ])
  }
  if (e.job) fieldsByKey.set('job', ['Job', identifier(e.job)])
  if (e.data.at && Number.isFinite(Number(e.data.at))) details['Device time'] = localTime(Number(e.data.at))
  const groups = eventGroups.map(([group, keys]) => {
    const rows: Record<string, ReactNode> = {}
    for (const key of keys) {
      const field = fieldsByKey.get(key)
      if (!field) continue
      rows[field[0]] = field[1]
      fieldsByKey.delete(key)
    }
    return Object.keys(rows).length ? <Facts key={group} label={group} rows={rows} /> : null
  })
  // Keep event-specific diagnostics before the shared stream settings.
  for (const [name, value] of fieldsByKey.values()) details[name] = value
  return (
    <div className="event-facts">
      {Object.keys(details).length > 0 && <Facts label="Event" rows={details} />}
      {groups}
    </div>
  )
}

function TimelineEvent({ event: e, recovery }: { event: EventRow; recovery?: string }) {
  // Mount the diagnostic rows on first expansion and keep them for the reverse transition.
  const [expanded, toggle] = useState<boolean>()
  const open = !!expanded
  const info = { ...e.settings, ...e.data }
  const reason = issueReason(e)
  const problem = !!reason || /error|failed|timeout|expired|disconnected|unavailable|stalled/.test(e.kind)
  const description = problem
    ? e.data.http_status
      ? 'HTTP ' + e.data.http_status + (reason ? ' — ' + reason : '')
      : reason
    : e.kind === 'play'
      ? info.mode
      : e.kind === 'assign'
        ? info.worker_name
        : (e.kind === 'next_episode' || e.kind === 'autoplay') && info.nextEpisode != null
          ? (info.nextSeason != null ? 'S' + info.nextSeason + ' ' : '') + 'E' + info.nextEpisode
          : e.kind === 'seek' || e.kind === 'skip_intro'
            ? clock(Number(info.value) || 0)
            : ['buffered', 'playing'].includes(e.kind) && typeof info.value === 'number'
              ? info.value.toFixed(2) + ' s'
              : e.data.class
  return (
    <li className="view-event" data-problem={problem}>
      <button aria-expanded={open} onClick={() => toggle(!open)}>
        <small>{localTime(e.time)}</small>
        <span className={problem ? 'warning' : undefined}>{label(e.kind)}</span>
        <small className="view-context">
          {description}
          {e.kind === 'play' && info.quality && <span>{info.quality}</span>}
        </small>
        <small>{clock(e.position)}</small>
        <ChevronDown size={15} />
      </button>
      <div className="disclosure" inert={!open}>
        <div>
          {expanded !== undefined && (
            <EventFacts event={e} problem={problem} reason={reason} recovery={recovery} />
          )}
        </div>
      </div>
    </li>
  )
}
function Timeline({ session }: { session: DeviceSession }) {
  const [events, set] = useState<EventRow[]>([])
  const [error, fail] = useState('')
  const after = useRef(0)
  const [limit, setLimit] = useState(100)
  const [loaded, setLoaded] = useState(false)
  const list = useRef<HTMLOListElement>(null)
  const previousCount = useRef<number>(undefined)
  const live = ['Starting', 'Playing', 'Paused'].includes(session.status)
  const hasMore = events.length >= limit
  const recovery = recoveries(events)
  useLayoutEffect(() => {
    if (!loaded) return
    const start = previousCount.current
    previousCount.current = events.length
    // Reveal only appended rows. Existing disclosures and the initial snapshot stay put.
    if (
      start === undefined ||
      start >= events.length ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return
    const rows = Array.from(list.current!.children).slice(start)
    const heights = rows.map((row) => row.getBoundingClientRect().height)
    rows.forEach((row, i) =>
      row.animate(
        { height: ['0px', heights[i] + 'px'], opacity: [0, 1], overflow: ['clip', 'clip'] },
        { duration: 240, easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)' },
      ),
    )
  }, [events.length, loaded])
  useEffect(() => {
    if (hasMore) return
    let timer = 0,
      current = true
    async function load() {
      try {
        const page = await api<EventRow[]>('admin/history', { session: session.id, after: after.current })
        if (!current) return
        setLoaded(true)
        fail('')
        if (page.length) {
          after.current = page[page.length - 1].id
          set((prev) => [...prev, ...page])
        }
      } catch (e) {
        if (current) fail(message(e))
      }
      if (current && live) timer = window.setTimeout(load, 3000)
    }
    void load()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [session.id, live, hasMore])
  return (
    <div className="view-events">
      <div className="view-columns" aria-hidden="true">
        <span>Time</span>
        <span>Event</span>
        <span>Details</span>
        <span>Position</span>
      </div>
      {error && <p role="alert">{error}</p>}
      {loaded && !events.length && !error && (
        <small>{live ? 'Waiting for events…' : 'Event details unavailable'}</small>
      )}
      <ol ref={list} aria-label="Playback events">
        {events.map((e) => (
          <TimelineEvent key={e.id} event={e} recovery={recovery.get(e.id)} />
        ))}
      </ol>
      {hasMore && (
        <button className="text-link" onClick={() => setLimit(events.length + 100)}>
          <ChevronDown size={15} />
          Load more events
        </button>
      )}
    </div>
  )
}
function DeviceSessions({ sessions }: { sessions: DeviceSession[] }) {
  const [selected, select] = useState(sessions[0]?.id)
  const active = sessions.find((session) => session.id === selected) ?? sessions[0]
  if (!active) return <p>Session details unavailable</p>
  return (
    <div className="session-browser">
      <div className="session-rail">
        <div className="session-caption">
          <h2>Sessions</h2>
          <small>Newest first</small>
        </div>
        <div
          role="tablist"
          aria-label="Device sessions"
          aria-orientation="vertical"
          onKeyDown={(event) => {
            const index = sessions.indexOf(active)
            const last = sessions.length - 1
            const next = {
              ArrowUp: index === 0 ? last : index - 1,
              ArrowDown: index === last ? 0 : index + 1,
              Home: 0,
              End: last,
            }[event.key]
            if (next === undefined) return
            event.preventDefault()
            select(sessions[next].id)
            event.currentTarget.querySelectorAll('button')[next].focus()
          }}
        >
          {sessions.map((session) => {
            const Device = /iPhone|Android|iPad/.test(session.device) ? Smartphone : Monitor
            const current = session === active
            return (
              <button
                key={session.id}
                className="view-device"
                role="tab"
                id={'device-' + session.id}
                aria-controls={'session-' + session.id}
                tabIndex={current ? 0 : -1}
                aria-selected={current}
                onClick={() => select(session.id)}
              >
                <Device size={18} />
                <span>
                  {deviceName(session.device)}
                  <small>{date(session.started)}</small>
                </span>
                <Status item={session} />
                <ChevronRight size={16} />
              </button>
            )
          })}
        </div>
      </div>
      {/* Inactive sessions keep their loaded events and disclosures, with polling paused. */}
      {sessions.map((session) => (
        <Activity key={session.id} mode={session === active ? 'visible' : 'hidden'}>
          <section
            className="view-session"
            role="tabpanel"
            id={'session-' + session.id}
            aria-labelledby={'device-' + session.id}
          >
            <Timeline session={session} />
            <aside className="view-details">
              <div>
                <h3>Session details</h3>
                <Facts
                  rows={{
                    Started: localTimestamp(session.started),
                    'Last activity': localTimestamp(session.updated),
                    'Time watched': clock(session.seconds),
                    Session: identifier(session.id),
                  }}
                />
              </div>
            </aside>
          </section>
        </Activity>
      ))}
    </div>
  )
}
type DetailRoute = { id: string; origin?: LibraryEntry['playbackOrigin'] }

function PlaybackDetails({ id, origin }: DetailRoute) {
  const { data, error } = useHistory<{ item: Summary | null; sessions: DeviceSession[] }>({ id })
  const item = data?.item
  const delayed = useLoadingDelay()
  const back = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    if (origin) back.current?.focus({ preventScroll: true })
  }, [origin])
  return (
    <article className="playback-details" aria-busy={!data && !error}>
      <a
        ref={back}
        className="text-link playback-back"
        href={'#admin/' + (origin ?? 'history')}
        onClick={(event) => {
          if (!origin || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          history.back()
        }}
      >
        <ArrowLeft size={17} />
        {origin === 'activity' ? 'Back to Activity' : 'Back to playback history'}
      </a>
      {error && <p role="alert">{error}</p>}
      {!data && !error && delayed && <p role="status">Loading playback details…</p>}
      {data && !item && <h1>Playback unavailable</h1>}
      {item && (
        <>
          <div className="playback-heading">
            <ArtworkImage imageKey={item.cover} size={480} />
            <div>
              <h1>
                <PlaybackTitle title={item.title} />
              </h1>
              <div className="view-summary">
                <strong>{item.viewer}</strong>
                <span>{clock(item.seconds)} watched</span>
                <Status item={item} />
              </div>
            </div>
          </div>
          <progress value={item.position} max={item.duration} aria-label="Playback progress" />
          <DeviceSessions sessions={data.sessions} />
        </>
      )}
    </article>
  )
}

export function PlaybackHistory({
  viewers,
  id,
  origin,
}: {
  viewers: string[]
  id?: string
  origin?: DetailRoute['origin']
}) {
  const [search, enter] = useState(''),
    [query, filter] = useState(''),
    [viewer, user] = useState(''),
    [device, select] = useState(''),
    [period, range] = useState('All time'),
    [issues, flag] = useState(false),
    [offset, page] = useState(0)
  useEffect(() => {
    const timer = setTimeout(() => {
      filter(search.trim())
      page(0)
    }, 200)
    return () => clearTimeout(timer)
  }, [search])
  const since = new Date()
  since.setHours(0, 0, 0, 0)
  if (period === 'Last 7 days') since.setDate(since.getDate() - 6)
  if (period === 'Last 30 days') since.setDate(since.getDate() - 29)
  // Keep the last list and its filters ready for Back. Only the visible page polls.
  const { data, resultKey, pending, error } = useHistory<{ items: Summary[]; devices: string[] }>(
    id
      ? null
      : {
          search: query,
          viewer,
          device,
          since: period === 'All time' ? 0 : since.getTime(),
          issues,
          offset,
        },
  )
  if (id) return <PlaybackDetails key={id} id={id} origin={origin} />
  return (
    <>
      <AdminTable
        title="Playback history"
        className="history-table"
        resultKey={resultKey}
        busy={pending && !error}
        columns={['Title / Viewer', 'Device', 'Last activity', 'Progress', 'Status']}
        empty={data && !data.items.length ? 'No playback history' : undefined}
        actions={
          <>
            <label className="history-search">
              <Search size={16} />
              <input
                aria-label="Search playback history"
                value={search}
                onChange={(e) => enter(e.target.value)}
                placeholder="Search titles"
              />
            </label>
            <Dropdown
              label="Viewer"
              value={viewer || 'All viewers'}
              options={['All viewers', ...viewers]}
              onChange={(x) => {
                user(x === 'All viewers' ? '' : x)
                page(0)
              }}
            />
            <Dropdown
              label="Device"
              renderOption={deviceName}
              value={device || 'All devices'}
              options={['All devices', ...(data?.devices ?? [])]}
              onChange={(x) => {
                select(x === 'All devices' ? '' : x)
                page(0)
              }}
            />
            <Dropdown
              label="Date"
              value={period}
              options={['All time', 'Today', 'Last 7 days', 'Last 30 days']}
              onChange={(x) => {
                range(x)
                page(0)
              }}
            />
            <button
              className="admin-button"
              aria-pressed={issues}
              onClick={() => {
                flag(!issues)
                page(0)
              }}
            >
              <TriangleAlert size={16} />
              Problems only
            </button>
          </>
        }
      >
        {data?.items.slice(0, 30).map((s) => (
          <tr key={s.id} className="view-row">
            <td>
              <a className="view-title" href={'#admin/history/' + s.id}>
                <ArtworkImage imageKey={s.cover} size={480} lazy />
                <span>
                  <PlaybackTitle title={s.title} />
                  <small>{s.viewer}</small>
                </span>
              </a>
            </td>
            <td>
              {deviceName(s.device)}
              {s.devices > 1 && <span className="view-extra"> +{s.devices - 1}</span>}
            </td>
            <td>
              <time>{date(s.updated)}</time>
            </td>
            <td>
              {clock(s.position)} <span className="dim">/ {clock(s.duration)}</span>
              <progress value={s.position} max={s.duration} aria-label="Playback progress" />
            </td>
            <td>
              <Status item={s} />
            </td>
          </tr>
        ))}
      </AdminTable>
      {error && <p role="alert">{error}</p>}
      {(offset > 0 || Number(data?.items.length) > 30) && (
        <div className="history-pages">
          <button className="admin-button" disabled={pending || !offset} onClick={() => page(offset - 30)}>
            <ChevronLeft size={16} />
            Previous
          </button>
          <button
            className="admin-button"
            disabled={pending || !data || data.items.length <= 30}
            onClick={() => page(offset + 30)}
          >
            Next
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </>
  )
}
