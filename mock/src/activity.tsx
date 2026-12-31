import { useState, useEffect } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Cpu,
  Gauge,
  ListChecks,
  Menu,
  Settings2,
  Cable,
  Pause,
  Play,
  X,
} from 'lucide-react'
import { SimulatorButton } from './simulation'
import { art, clock, findTitle } from './catalog'
import { ProgressBar } from './browse'
import { Dropdown } from './dropdown'
import { Performance } from './performance'
import { useSetting, readConfig } from './settings'
import { ServerSettings } from './preferences'
import { Integrations } from './integrations'
import { Compatibility } from './compatibility'
import { streams, jobs, issues, machines, displayTime, bitrate, measures, type Machine } from './samples'

const pages = [
  { id: 'activity', name: 'Activity', icon: Activity },
  { id: 'performance', name: 'Performance', icon: Gauge },
  { id: 'compatibility', name: 'Compatibility', icon: Cpu },
  { id: 'jobs', name: 'Library jobs', icon: ListChecks },
  { id: 'review', name: 'Review queue', icon: CircleAlert },
  { id: 'settings', name: 'Settings', icon: Settings2 },
  { id: 'integrations', name: 'Integrations', icon: Cable },
]
const modes = ['All sessions', 'Direct play', 'Transcoding']
type Session = (typeof streams)[number]
type Entry = { time: number; subject: string; message: string; link: string }
type JobState = { seconds: number; paused: boolean; offset: number }
const newWork = () => jobs.map((job) => ({ seconds: 0, paused: false, offset: job.start }))

function SessionRow({
  item,
  machine,
  seconds,
  load,
  rate,
  opened,
  toggle,
}: {
  item: Session
  machine: Machine
  seconds: number
  load: number
  rate: number
  opened: boolean
  toggle: () => void
}) {
  const t = findTitle(item.id)
  const telemetry = measures(seconds / 2, machine, load)
  const pos = (item.start + seconds) % (t.minutes * 60)
  return (
    <div className="session-row">
      <button
        className="session-cols session-line"
        onClick={toggle}
        aria-expanded={opened}
        aria-label={'Inspect ' + t.name}
      >
        <span className="session-media">
          <img src={art(t, 'still')} alt="" />
          <span>
            <strong>{t.name}</strong>
            <small>{t.episode?.join('\u2003') || t.year + '\u2003Movie'}</small>
          </span>
        </span>
        <span className="client">
          <item.icon size={18} />
          <span>
            {item.device}
            <small>{item.client}</small>
          </span>
        </span>
        <span className="method">
          <span className={item.direct ? 'positive' : 'warning'}>
            <i />
            {item.direct ? 'Direct play' : 'Transcoding'}
          </span>
          <small>
            {item.direct
              ? '4K HDR\u2003HEVC'
              : machine.sessionEncoder + '\u2003' + telemetry.speed.toFixed(1) + '×'}
          </small>
        </span>
        <span className="position">
          <span>
            {clock(pos)} <span className="dim">/ {clock(t.minutes * 60)}</span>
          </span>
          <ProgressBar pct={pos / (t.minutes * 60)} />
        </span>
        <span className="rate">{rate.toFixed(1)} Mbps</span>
        <ChevronDown size={17} />
      </button>
      {opened && (
        <div className="session-expanded">
          <div>
            <h3>{item.direct ? 'Direct play' : 'Reason for transcoding'}</h3>
            <p>{item.reason}</p>
            <a className="text-link" href={'#title/' + item.id}>
              View title
              <ArrowUpRight size={15} />
            </a>
          </div>
          <dl>
            <div>
              <dt>Source</dt>
              <dd>{item.source}</dd>
            </div>
            <div>
              <dt>Output</dt>
              <dd>{item.output}</dd>
            </div>
            <div>
              <dt>Encoder</dt>
              <dd>{item.direct ? 'None' : machine.sessionEngine}</dd>
            </div>
          </dl>
          <dl>
            <div>
              <dt>Audio</dt>
              <dd>{item.audio}</dd>
            </div>
            <div>
              <dt>Subtitles</dt>
              <dd>{item.subs}</dd>
            </div>
            <div>
              <dt>Buffer</dt>
              <dd>{item.direct ? '48s' : telemetry.buffer.toFixed(0) + 's'}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  )
}

function Sessions({
  machine,
  tick,
  load,
  events,
}: {
  machine: Machine
  load: number
  tick: number
  events: Entry[]
}) {
  const [mode, filter] = useState(modes[0])
  const [expanded, expand] = useState('severance')
  const visible = streams.filter((s) => mode === modes[0] || mode === modes[s.direct ? 1 : 2])
  const out = streams.reduce((sum, _, i) => sum + bitrate(tick, i), 0)
  return (
    <>
      <div className="admin-section-heading">
        <h2>
          Now playing <span className="count">{visible.length}</span>
        </h2>
        <Dropdown label="Playback mode" options={modes} value={mode} onChange={filter} />
      </div>
      <div className="admin-box session-table">
        <div className="session-cols column-headings">
          <span>Title</span>
          <span>Device</span>
          <span>Playback</span>
          <span>Progress</span>
          <span className="rate">Outbound</span>
        </div>
        {visible.map((s) => (
          <SessionRow
            key={s.id}
            item={s}
            machine={machine}
            seconds={tick * 2}
            load={load}
            rate={bitrate(tick, streams.indexOf(s))}
            opened={expanded === s.id}
            toggle={() => expand(expanded === s.id ? '' : s.id)}
          />
        ))}
        <div className="stream-totals">
          <span>
            Total outbound <strong>{out.toFixed(1)} Mbps</strong>
          </span>
          <a className="text-link" href="#admin/performance">
            Performance <ChevronRight size={14} />
          </a>
        </div>
      </div>
      <h2>Recent events</h2>
      <div className="admin-box events">
        {events.map((event, i) => (
          <a key={i} href={event.link}>
            <time>{displayTime(event.time)}</time>
            <strong>{event.subject}</strong>
            <span>{event.message}</span>
            <ChevronRight size={15} />
          </a>
        ))}
      </div>
    </>
  )
}

function JobList({
  state,
  change,
  previews,
}: {
  previews: boolean
  state: JobState[]
  change: (i: number, restart: boolean) => void
}) {
  return (
    <>
      <div className="admin-box tasks">
        <div className="task-cols column-headings">
          <span>Task</span>
          <span>Status</span>
          <span>Files processed</span>
          <span>Action</span>
        </div>
        {jobs.map((j, i) => {
          const job = state[i]
          const count = Math.min(j.total, job.offset + Math.floor(job.seconds / (i + 1)))
          const disabled = !previews && j.source === 'FFmpeg'
          const done = count === j.total
          const action = done ? 'Run again' : job.paused ? 'Resume' : 'Pause'
          return (
            <div className="task-cols task" key={j.name}>
              <div className="task-name">
                <j.icon size={19} />
                <span>
                  <strong>{j.name}</strong>
                  <small>{j.source}</small>
                </span>
              </div>
              <span className={done ? 'positive' : job.paused ? 'warning' : ''}>
                {disabled ? 'Disabled' : done ? 'Complete' : job.paused ? 'Paused' : 'Running'}
              </span>
              <div className="task-count">
                <div>
                  {count.toLocaleString('en-US')} / {j.total.toLocaleString('en-US')}
                  <span>{Math.floor((count / j.total) * 100)}%</span>
                </div>
                <ProgressBar pct={count / j.total} />
              </div>
              {disabled ? (
                <a className="text-link" href="#admin/settings">
                  Settings
                </a>
              ) : (
                <button
                  className="admin-button"
                  aria-label={action + ' ' + j.name}
                  onClick={() => change(i, done)}
                >
                  {job.paused || done ? <Play size={14} /> : <Pause size={14} />}
                  {action}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

function Review({
  resolved,
  onChange,
}: {
  resolved: Record<string, string>
  onChange: (name: string, option: string) => void
}) {
  const remaining = issues.filter((issue) => !resolved[issue.file])
  return (
    <>
      <h2>
        Needs attention <span className="count">{remaining.length}</span>
      </h2>
      <div className="admin-box reviews">
        {remaining.length === 0 && (
          <p className="positive">
            <Check size={18} />
            All files reviewed
          </p>
        )}
        {remaining.map((issue) => (
          <div key={issue.file}>
            <span>
              <strong>{issue.file}</strong>
              <small>{issue.reason}</small>
            </span>
            <div>
              {issue.options.map((option) => (
                <button key={option} className="admin-button" onClick={() => onChange(issue.file, option)}>
                  {option}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {remaining.length < issues.length && (
        <>
          <h2>Reviewed</h2>
          <div className="admin-box reviews">
            {Object.entries(resolved).map(
              ([name, value]) =>
                value && (
                  <div key={name}>
                    <span>
                      <strong>{name}</strong>
                      <small>{value}</small>
                    </span>
                    <button className="admin-button" onClick={() => onChange(name, '')}>
                      Undo
                    </button>
                  </div>
                ),
            )}
          </div>
        </>
      )}
    </>
  )
}

// Keep existing opt-outs when per-machine codec settings gain an encoder scope.
function scopeCodecSettings(keys: string[]) {
  return keys.map((key) => {
    const [name, codec, scoped] = key.split(':')
    const host = machines.find((m) => m.name === name)
    return scoped || !host ? key : [name, host.hardware[0], codec].join(':')
  })
}

export function ActivityPage({ section, machine }: { section: string; machine: Machine }) {
  const page = pages.find((p) => p.id === section) || pages[0]
  const previews = readConfig(machine.name).thumbnails
  const [live, setLive] = useState(true)
  const [tick, advance] = useState(0)
  const [start] = useState(Date.now)
  const time = start + tick * 2000
  const [work, update] = useState(newWork)
  const load = work.filter(
    (job, i) =>
      !job.paused &&
      (previews || jobs[i].source !== 'FFmpeg') &&
      job.offset + Math.floor(job.seconds / (i + 1)) < jobs[i].total,
  ).length
  const [loads, setLoads] = useState([{ tick: -78, load }])
  useEffect(() => {
    setLoads((previous) => (previous.at(-1)?.load === load ? previous : [...previous, { tick, load }]))
  }, [load, tick])
  const [menu, showMenu] = useState(false)
  const [resolved, setResolved] = useState<Record<string, string>>({})
  const [disabled, setDisabled] = useSetting<string[]>('disabled', [], scopeCodecSettings)
  const [entries, record] = useState<Entry[]>([])
  const pending = issues.filter((item) => !resolved[item.file]).length
  const initial: Entry[] = [
    {
      time: start - 30000,
      subject: 'Subtitles',
      message: 'No Swedish subtitles found for Dark S1 E1',
      link: '#admin/review',
    },
    {
      time: start - 94000,
      subject: 'Matching',
      message: 'Two possible matches for The.Thing.1080p.mkv',
      link: '#admin/review',
    },
    {
      time: start - 156000,
      subject: 'Library scan',
      message: 'Started scanning movies and series',
      link: '#admin/jobs',
    },
    {
      time: start - 1062000,
      subject: 'Playback',
      message: 'Desktop started Severance S2 E1',
      link: '#title/severance',
    },
    {
      time: start - 6138000,
      subject: 'Playback',
      message: 'Living room started Interstellar',
      link: '#title/interstellar',
    },
  ]
  function log(subject: string, message: string) {
    record((current) => [{ time, subject, message, link: '#admin/' + page.id }, ...current].slice(0, 8))
  }
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => {
      advance((t) => t + 1)
      update((before) =>
        before.map((item, i) =>
          item.paused || (!previews && jobs[i].source === 'FFmpeg')
            ? item
            : { ...item, seconds: item.seconds + 2 },
        ),
      )
    }, 2000)
    return () => clearInterval(id)
  }, [live, previews])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') showMenu(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])
  const link = (p: (typeof pages)[number]) => (
    <a
      key={p.id}
      href={'#admin/' + p.id}
      onClick={() => showMenu(false)}
      aria-current={p === page ? 'page' : undefined}
    >
      <p.icon size={18} />
      {p.name}
      {p.id === 'review' && pending > 0 && <span className="count">{pending}</span>}
    </a>
  )
  return (
    <div className={'admin' + (menu ? ' menu-open' : '')}>
      {menu && (
        <button className="drawer-background" aria-label="Close menu" onClick={() => showMenu(false)} />
      )}
      <aside className="admin-rail">
        <a href="#home" className="brand">
          <img src="/mark.svg" alt="" />
          Kino
        </a>
        <div role="navigation" aria-label="Administration" className="side-links">
          <small>Server</small>
          {pages.slice(0, 3).map(link)}
          <small>Library</small>
          {pages.slice(3, 5).map(link)}
          <small>Configuration</small>
          {pages.slice(5).map(link)}
        </div>
        <a className="return-link" href="#home">
          <ArrowLeft size={17} />
          Back to library
        </a>
      </aside>
      <div className="admin-workspace">
        <div className="admin-bar">
          <button
            className="icon-btn drawer-toggle"
            onClick={() => showMenu(!menu)}
            aria-label="Administration menu"
            aria-expanded={menu}
          >
            {menu ? <X size={21} /> : <Menu size={21} />}
          </button>
          <strong>Administration</strong>
          <span className="admin-path">
            <ChevronRight size={14} />
            {page.name}
          </span>
          <div className="admin-tools">
            <button
              className="live-toggle"
              aria-label={live ? 'Pause simulation' : 'Resume simulation'}
              onClick={() => setLive(!live)}
            >
              <i className={live ? 'positive' : 'subtle'} />
              {live ? 'Simulated data' : 'Paused'}
              {live ? <Pause size={13} /> : <Play size={13} />}
            </button>
            <SimulatorButton />
          </div>
        </div>
        <main className="admin-main">
          <h1>{page.name}</h1>
          {page.id === 'activity' && (
            <Sessions
              machine={machine}
              load={load}
              tick={tick}
              events={[...entries, ...initial].slice(0, 8)}
            />
          )}
          {page.id === 'performance' && (
            <Performance key={machine.name} machine={machine} tick={tick} start={start} loads={loads} />
          )}
          {page.id === 'compatibility' && (
            <Compatibility
              key={machine.name}
              machine={machine}
              disabled={disabled}
              toggle={(key) => {
                setDisabled((keys) => (keys.includes(key) ? keys.filter((id) => id !== key) : [...keys, key]))
              }}
            />
          )}
          {page.id === 'settings' && <ServerSettings key={machine.name} machine={machine} />}
          {page.id === 'integrations' && <Integrations />}
          {page.id === 'jobs' && (
            <JobList
              state={work}
              previews={previews}
              change={(index, restart) => {
                log(
                  'Library jobs',
                  jobs[index].name + (restart ? ' restarted' : work[index].paused ? ' resumed' : ' paused'),
                )
                update((before) =>
                  before.map((job, i) =>
                    index !== i
                      ? job
                      : restart
                        ? { seconds: 0, paused: false, offset: 0 }
                        : { ...job, paused: !job.paused },
                  ),
                )
              }}
            />
          )}
          {page.id === 'review' && (
            <Review
              resolved={resolved}
              onChange={(name, result) => {
                setResolved((before) => ({ ...before, [name]: result }))
                log('Review queue', name + ' — ' + (result || 'Reopened'))
              }}
            />
          )}
        </main>
      </div>
    </div>
  )
}
