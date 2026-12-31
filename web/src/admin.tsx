import { Metadata } from '../shared/metadata'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  History as HistoryIcon,
  Ban,
  CirclePause,
  CirclePlay,
  Clapperboard,
  Eraser,
  Info,
  KeyRound,
  Link2,
  Link2Off,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserRound,
  UserX,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Check,
  ChevronRight,
  CircleAlert,
  Cpu,
  Gauge,
  FolderOpen,
  ListChecks,
  LoaderCircle,
  Lock,
  Menu,
  Plug,
  Server,
  Settings2,
  SlidersHorizontal,
  TriangleAlert,
  Users,
  X,
} from 'lucide-react'
import { api, isSeriesItem, type Media, type Stream, date, message } from './api'
import { Dropdown } from './dropdown'
import { Brand, ServerVersion } from './brand'
import { BusyIcon } from './busy-icon'
import { ActionDialog, CopyButton, Dialog } from './dialog'
import { Toggle } from './toggle'
import { Performance } from './performance'
import { measurements, type Usage, type Sample } from './metrics'
import { Skeleton, useLoadingDelay } from './skeleton'
import { SessionList, SessionRow, working } from './playback'
import { codecLabel } from './media-labels'
import { LibrarySources, useSourceHealth, type Source } from './sources'
import type { LibraryEntry } from './library-history'
import { PlaybackHistory } from './playback-history'
import { EpisodeOptions, NumberingRules, type Rule as NumberingRule } from './episode-numbering'
import { AdminTable } from './admin-table'
import { move } from './settings'

type Settings = {
  order: string[]
  streams: number
  ahead: number
  scan_minutes: number
  history_days: number
  event_days: number
  previews: boolean
  max_preparations: number
  detect_segments: boolean
  subtitles: boolean
  language: string
}
type Device = {
  id: string
  name: string
  kind: string
  encode: string[]
  decode: string[]
  issues: string[]
  scaling: boolean
  hardware_scale: boolean
}
type Inventory = { shared: boolean; devices: Device[]; ffmpeg: string; hdr: boolean; audio: boolean }
type Rule = { enabled: boolean; limit: number; disabled: string[] }
type Worker = {
  id: string
  name: string
  inventory: Inventory
  policy: { priority: number; accepting: boolean; limit: number; devices: Record<string, Rule> }
  expires: number
}
type Data = {
  settings: Settings
  workers: Worker[]
  users: [string, string, boolean, boolean][]
  tickets: [id: string, kind: 'invite' | 'recover' | 'worker' | 'bootstrap', expiry: number, label: string][]
  rules: NumberingRule[]
  review: [string, string, string, boolean][]
  sources: Source[]
  integrations: Record<string, { set: boolean; locked: boolean; editable: boolean; error: boolean }>
}
type LibraryAction = 'scan' | 'refresh' | { source: string }
type Live = {
  time: number
  server: Usage
  workers: Record<string, { usage: Usage; inventory: Inventory; probing: boolean }>
  sessions: Stream[]
  job: {
    id: string
    cancel_requested: boolean
    queued: { id: string; action: LibraryAction }[]
    action: LibraryAction
    current: string
    stage: string
    done: number
    total: number
    error: string
    pause_requested: boolean
    paused: boolean
    running: boolean
  }
}
type Run = (action: string, id?: string, value?: unknown) => Promise<boolean>
const pages = [
  ['activity', 'Activity', Activity, 'Server'],
  ['history', 'Playback history', HistoryIcon],
  ['performance', 'Performance', Gauge],
  ['workers', 'Workers', Server],
  ['compatibility', 'Compatibility', Cpu],
  ['sources', 'Library sources', FolderOpen, 'Library'],
  ['jobs', 'Library jobs', ListChecks],
  ['review', 'Review queue', CircleAlert],
  ['users', 'Users', Users, 'Configuration'],
  ['settings', 'Settings', Settings2],
  ['integrations', 'Integrations', Plug],
] as const
function Btn({
  children,
  click,
  disabled = false,
  busy,
}: {
  children: ReactNode
  click: () => void
  disabled?: boolean
  busy?: boolean
}) {
  return (
    <button className="admin-button" disabled={disabled || busy} aria-busy={busy} onClick={click}>
      {children}
    </button>
  )
}
const minimumSpin = () => new Promise<void>((resolve) => setTimeout(resolve, 1000))

// The POST queues work. Keep feedback visible until the next live snapshot takes over.
function useJobFeedback<T extends string>(sample: object | undefined) {
  const [starting, start] = useState<T>()
  const [queued, queue] = useState<T>()
  useEffect(() => queue(undefined), [sample])
  useEffect(() => {
    if (!queued) return
    const timeout = setTimeout(() => queue(undefined), 3000)
    return () => clearTimeout(timeout)
  }, [queued])
  async function begin(action: T, request: Promise<boolean>) {
    start(action)
    const minimum = minimumSpin()
    if (await request) queue(action)
    await minimum
    start(undefined)
  }
  return [starting ?? queued, begin] as const
}

function JobPause({ job, run, disabled }: { job: Live['job']; run: Run; disabled: boolean }) {
  const [target, setTarget] = useState<boolean>()
  const requested = job.pause_requested ?? job.paused
  useEffect(() => {
    if (requested === target) setTarget(undefined)
  }, [requested, target])
  const next = target ?? requested
  const changing = next !== job.paused
  async function change() {
    setTarget(!job.paused)
    if (!(await run('pause', undefined, !job.paused))) setTarget(undefined)
  }
  return (
    <Btn click={change} busy={changing} disabled={disabled}>
      <BusyIcon icon={job.paused ? CirclePlay : CirclePause} size={16} />
      {changing ? (next ? 'Pausing…' : 'Resuming…') : job.paused ? 'Resume' : 'Pause'}
    </Btn>
  )
}

function JobControls({ id, job, run }: { id: string; job?: Live['job']; run: Run }) {
  const [pending, setPending] = useState(false)
  const cancelling = pending || !!job?.cancel_requested
  async function cancel() {
    setPending(true)
    if (!(await run('cancel-job', id))) setPending(false)
  }
  return (
    <div className="cell-actions">
      {job && <JobPause job={job} run={run} disabled={cancelling} />}
      <Btn click={cancel} busy={cancelling}>
        <BusyIcon icon={X} size={16} />
        {cancelling ? 'Cancelling…' : 'Cancel'}
      </Btn>
    </div>
  )
}

function SourceScan({
  path,
  job,
  run,
  disabled,
}: {
  path: string
  job?: Live['job']
  run: Run
  disabled: boolean
}) {
  const [pending, begin] = useJobFeedback<'scan'>(job)
  const matches = (action: LibraryAction) => typeof action === 'object' && action.source === path
  const scanning = (job?.running && matches(job.action)) || job?.queued.some(({ action }) => matches(action))
  return (
    <Btn
      click={() => begin('scan', run('scan-source', path))}
      busy={!!pending || scanning}
      disabled={disabled || job?.queued.some(({ action }) => typeof action === 'string')}
    >
      <BusyIcon icon={ScanSearch} size={16} /> Scan
    </Btn>
  )
}

function LibraryActions({ job, run }: { job?: Live['job']; run: Run }) {
  const [pending, begin] = useJobFeedback<'scan' | 'refresh'>(job)
  const active = pending ?? (job?.running ? job.action : job?.queued[0]?.action)
  const busy = job?.paused ? undefined : active
  return (
    <>
      <Btn busy={busy === 'scan'} disabled={!!active} click={() => begin('scan', run('scan'))}>
        <BusyIcon icon={ScanSearch} size={16} />
        Scan entire library
      </Btn>
      <Btn busy={busy === 'refresh'} disabled={!!active} click={() => begin('refresh', run('refresh'))}>
        <RefreshCw className="spin-when-busy" size={16} />
        Refresh metadata and previews
      </Btn>
    </>
  )
}

function ProbeButton({ worker, run, id }: { worker?: Live['workers'][string]; run: Run; id: string }) {
  const [pending, begin] = useJobFeedback(worker)
  return (
    <Btn
      disabled={!worker}
      busy={!!pending || !!worker?.probing}
      click={() => begin('probe', run('probe', id))}
    >
      <RefreshCw className="spin-when-busy" size={16} /> Probe again
    </Btn>
  )
}
function Line({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="line">
      <div>
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </div>
      {children}
    </div>
  )
}
function NumberField({
  label,
  value,
  save,
  min = 1,
  max = 64,
}: {
  label: string
  value: number
  save: (v: number) => void
  min?: number
  max?: number
}) {
  return (
    <input
      className="number"
      key={value}
      aria-label={label}
      type="number"
      min={min}
      max={max}
      defaultValue={value}
      onBlur={(e) => {
        const n = Math.round(+e.target.value)
        if (n !== value && n >= min && n <= max) save(n)
        else e.target.value = String(value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}
const tickets = {
  invite: {
    title: 'Create invite',
    icon: UserPlus,
    detail: 'Share this link privately. One person can use it to join your library within 24 hours.',
  },
  worker: {
    title: 'Add new worker',
    icon: Plus,
    detail: 'Enter this token when the worker prompts you to join. It works once and expires in 10 minutes.',
  },
  recover: {
    title: 'Recovery link',
    icon: KeyRound,
    detail: 'Share this link privately with the account owner. It works once and expires in 30 minutes.',
  },
}
const inviteName = { label: 'Invite name (optional)', min: 0, max: 64 }
const inviteHint = 'Only administrators see this name. The recipient chooses their own username.'

function TicketButton({
  action,
  run,
  id,
  disabled,
}: {
  action: keyof typeof tickets
  run: Run
  id?: string
  disabled?: boolean
}) {
  const [ticket, show] = useState<{ creating?: boolean; value?: string; error?: string }>()
  const { creating, value, error } = ticket ?? {}
  const { title, icon: Icon, detail } = tickets[action]
  const invite = action === 'invite'
  async function create(name?: string) {
    // A dismissed request must never populate a later dialog.
    const pending = { creating: true }
    show(pending)
    try {
      const { link } = await api<{ link: string }>('admin', { action, id, name })
      show((current) => (current === pending ? { value: link } : current))
      void run('')
    } catch (e) {
      show((current) => (current === pending ? { error: message(e) } : current))
    }
  }
  return (
    <>
      <Btn click={() => (invite ? show({}) : create())} disabled={disabled}>
        <Icon size={16} />
        {title}
      </Btn>
      {ticket && (
        <Dialog title={invite && value ? 'Invite ready' : title} close={() => show(undefined)}>
          {value ? (
            <>
              <p>{detail}</p>
              <CopyButton label={action === 'worker' ? 'Copy token' : 'Copy URL'} value={value} />
            </>
          ) : invite ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!creating) void create(String(new FormData(e.currentTarget).get('name')).trim())
              }}
            >
              <label>
                {inviteName.label}
                <input name="name" autoComplete="off" maxLength={inviteName.max} placeholder="e.g. Alex" />
              </label>
              <small>{inviteHint}</small>
              {error && <p role="alert">{error}</p>}
              <button type="submit" className="button primary" disabled={creating} aria-busy={creating}>
                <BusyIcon icon={Link2} size={18} />
                Create link
              </button>
            </form>
          ) : error ? (
            <p role="alert">{error}</p>
          ) : (
            <LoaderCircle aria-label="Creating" className="spin" />
          )}
        </Dialog>
      )}
    </>
  )
}

function PendingLinks({
  links,
  cancel,
  rename,
}: {
  links: Data['tickets']
  cancel: (id: string) => void
  rename: (id: string, name: string) => Promise<void>
}) {
  const [editing, edit] = useState<{ id: string; name: string }>()
  const titles = {
    invite: 'Library invite',
    worker: 'Worker join token',
    recover: 'Account recovery',
    bootstrap: 'Administrator setup',
  }
  if (!links.length) return null
  return (
    <>
      <h2>Pending links</h2>
      <div className="admin-box">
        {links.map(([id, kind, expiry, label]) => (
          <Line
            key={id}
            title={label || titles[kind]}
            detail={(label ? 'Invite expires ' : 'Expires ') + date(expiry)}
          >
            {kind === 'invite' && (
              <Btn click={() => edit({ id, name: label })}>
                <Pencil size={16} /> Rename
              </Btn>
            )}
            <Btn click={() => cancel(id)}>
              <Link2Off size={16} /> Revoke
            </Btn>
          </Line>
        ))}
      </div>
      {editing && (
        <ActionDialog
          title="Rename invite"
          action="Save"
          icon={Save}
          field={{ ...inviteName, value: editing.name }}
          close={() => edit(undefined)}
          submit={(name) => rename(editing.id, name)}
        >
          <p>{inviteHint}</p>
        </ActionDialog>
      )}
    </>
  )
}

function DeviceName({ device }: { device: Device }) {
  const [info, show] = useState(false)
  const name = device.name.split(' · ')
  return (
    <>
      <span className="device-name">
        <Metadata parts={name} />
        <button
          className="icon-btn"
          type="button"
          aria-label={'Probe details for ' + name.join(' ')}
          onClick={() => show(true)}
        >
          <Info size={16} />
        </button>
      </span>
      {info && (
        <Dialog title="Probe details" close={() => show(false)}>
          <p>
            <Metadata parts={[...name, device.kind]} />
          </p>
          {device.issues.length ? (
            <ul className="probe-list">
              {device.issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          ) : (
            <p>No issues reported.</p>
          )}
        </Dialog>
      )}
    </>
  )
}

function WorkerStatus({ online, disconnected }: { online?: boolean; disconnected: boolean }) {
  if (online === undefined && !disconnected) return <Skeleton width="4em" />
  const label = disconnected ? 'Unknown' : online ? 'Online' : 'Offline'
  return (
    <span key={label} className={'status-chip' + (label === 'Online' ? ' positive' : '')}>
      {label}
    </span>
  )
}

const codecs = ['h264', 'hevc', 'hevc10', 'vp9', 'av1', 'mpeg2video']
function CodecHeader() {
  return (
    <div className="codec-row">
      <small>Codec</small>
      <small>Decode</small>
      <small>Encode</small>
      <small>Allow</small>
    </div>
  )
}

function PendingLine() {
  return (
    <Line title={<Skeleton width="9em" />} detail={<Skeleton width="13em" />}>
      <Skeleton width="5em" />
    </Line>
  )
}

function WorkerDevices({
  w,
  inv,
  run,
  compat = false,
}: {
  w: Worker
  inv: Inventory
  run: Run
  compat?: boolean
}) {
  const p = w.policy
  const set = (patch: Partial<Worker['policy']>) => run('policy', w.id, { ...p, ...patch })
  return inv.devices?.map((d) => {
    const r = p.devices[d.id] ?? { enabled: false, limit: 2, disabled: [] }
    const rule = (patch: Partial<Rule>) => set({ devices: { ...p.devices, [d.id]: { ...r, ...patch } } })
    return (
      <div key={d.id} className="admin-box device">
        <Line
          title={<DeviceName device={d} />}
          detail={
            <Metadata
              parts={[
                d.kind,
                d.hardware_scale ? 'Hardware scaling' : d.scaling ? 'CPU scaling' : 'Scaling unavailable',
                <code key="id">{d.id}</code>,
              ]}
            />
          }
        >
          {!compat && (
            <>
              <small>Capacity</small>
              <NumberField label={d.kind + ' capacity'} value={r.limit} save={(limit) => rule({ limit })} />
            </>
          )}
          <Toggle
            label={'Allow ' + d.kind}
            checked={r.enabled}
            disabled={!d.encode.includes('h264')}
            onChange={() => rule({ enabled: !r.enabled })}
          />
        </Line>
        {compat && (
          <>
            <CodecHeader />
            {codecs.map((codec) => (
              <div className="codec-row" key={codec}>
                <strong>{codecLabel(codec)}</strong>
                {[d.decode, d.encode].map((list, i) => (
                  <span key={i} className={list.includes(codec) ? 'positive' : 'dim'}>
                    {list.includes(codec) ? '✓ Yes' : '—'}
                  </span>
                ))}
                <Toggle
                  label={'Allow ' + codecLabel(codec)}
                  disabled={!r.enabled || !(d.decode.includes(codec) || d.encode.includes(codec))}
                  checked={
                    r.enabled &&
                    (d.decode.includes(codec) || d.encode.includes(codec)) &&
                    !r.disabled.includes(codec)
                  }
                  onChange={() =>
                    rule({
                      disabled: r.disabled.includes(codec)
                        ? r.disabled.filter((c) => c !== codec)
                        : [...r.disabled, codec],
                    })
                  }
                />
              </div>
            ))}
          </>
        )}
      </div>
    )
  })
}

function WorkerSettings({
  w,
  liveWorker,
  run,
  error,
  disconnected,
  close,
}: {
  w: Worker
  liveWorker?: Live['workers'][string]
  run: Run
  error: string
  disconnected: boolean
  close: () => void
}) {
  const [revoking, revoke] = useState(false)
  const inv = liveWorker?.inventory ?? w.inventory
  const p = w.policy
  const set = (patch: Partial<Worker['policy']>) => run('policy', w.id, { ...p, ...patch })
  return (
    <Dialog title={w.name} className="worker-settings" close={close}>
      {error && <p role="alert">{error}</p>}
      <div className="admin-box">
        <Line
          title="Accept new jobs"
          detail={
            <Metadata parts={[<code key="id">{w.id}</code>, 'Certificate expires ' + date(w.expires)]} />
          }
        >
          <Toggle
            label="Accept jobs"
            checked={p.accepting}
            onChange={() => set({ accepting: !p.accepting })}
          />
        </Line>
        <Line title="Priority" detail="Higher numbers are preferred.">
          <NumberField
            label="Worker priority"
            value={p.priority}
            min={-1000}
            max={1000}
            save={(priority) => set({ priority })}
          />
        </Line>
        <Line title="Concurrent jobs">
          <NumberField label="Worker capacity" value={p.limit} save={(limit) => set({ limit })} />
        </Line>
        <Line title="FFmpeg" detail={inv.ffmpeg || 'Awaiting first connection'}>
          <ProbeButton worker={disconnected ? undefined : liveWorker} id={w.id} run={run} />
          <Btn click={() => revoke(true)}>
            <Ban size={16} />
            Revoke
          </Btn>
        </Line>
      </div>

      <WorkerDevices w={w} inv={inv} run={run} />
      {revoking && (
        <ActionDialog
          title="Revoke worker access?"
          action="Revoke"
          icon={Ban}
          close={() => revoke(false)}
          submit={async () => {
            await api('admin', { action: 'revoke', id: w.id })
            close()
            void run('')
          }}
        >
          <p>
            Disconnect <strong>{w.name}</strong> and stop its current jobs. It will need a new token to
            rejoin.
          </p>
        </ActionDialog>
      )}
    </Dialog>
  )
}

type WorkerProps = {
  data?: Data
  live?: Live
  run: Run
  disconnected: boolean
}

function Workers({
  data,
  live,
  run,
  disconnected,
  error,
  title,
}: WorkerProps & { error: string; title: string }) {
  const [selected, select] = useState<string>()
  const worker = data?.workers.find((w) => w.id === selected)
  return (
    <>
      <AdminTable
        title={title}
        actions={data ? <TicketButton action="worker" run={run} /> : <Skeleton width="9em" />}
        columns={['Worker', 'Status', 'Priority', 'Concurrent jobs', 'Actions']}
        empty={data && !data.workers.length ? 'No workers enrolled' : undefined}
      >
        {!data && (
          <tr className="worker" aria-busy="true">
            <td colSpan={5}>
              <Skeleton width="12em" />
            </td>
          </tr>
        )}
        {data?.workers.map((w) => (
          <tr className="worker" key={w.id}>
            <td>
              <strong>{w.name}</strong>
            </td>
            <td>
              <WorkerStatus online={live && !!live.workers[w.id]} disconnected={disconnected} />
              {!w.policy.accepting && <small>Not accepting jobs</small>}
            </td>
            <td data-label="Priority">{w.policy.priority}</td>
            <td data-label="Concurrent jobs">{w.policy.limit}</td>
            <td>
              <div className="cell-actions">
                <Btn click={() => select(w.id)}>
                  <SlidersHorizontal size={16} />
                  Configure
                </Btn>
              </div>
            </td>
          </tr>
        ))}
      </AdminTable>
      {worker && (
        <WorkerSettings
          key={worker.id}
          w={worker}
          liveWorker={live?.workers[worker.id]}
          disconnected={disconnected}
          run={run}
          error={error}
          close={() => select(undefined)}
        />
      )}
    </>
  )
}

function Compatibility({ data, live, run, disconnected }: WorkerProps) {
  if (!data)
    return (
      <section className="worker" aria-busy="true" aria-label="Loading worker">
        <h2>
          <Skeleton width="6em" />
        </h2>
        <div className="admin-box device">
          <PendingLine />
          <CodecHeader />
          {codecs.map((codec) => (
            <div className="codec-row" key={codec}>
              <strong>{codecLabel(codec)}</strong>
              <Skeleton width="3em" />
              <Skeleton width="3em" />
              <Skeleton width="2.5em" />
            </div>
          ))}
        </div>
      </section>
    )
  if (!data.workers.length) return <p>No workers enrolled.</p>
  return data.workers.map((w) => (
    <section className="worker reveal" key={w.id}>
      <h2>
        {w.name}
        <WorkerStatus online={live && !!live.workers[w.id]} disconnected={disconnected} />
      </h2>
      <WorkerDevices w={w} inv={live?.workers[w.id]?.inventory ?? w.inventory} run={run} compat />
    </section>
  ))
}
function Config({ data, run }: { data: Settings; run: Run }) {
  const set = (patch: Partial<Settings>) => run('settings', '', { ...data, ...patch })
  return (
    <>
      <h2>Playback</h2>
      <div className="admin-box">
        <Line title="Concurrent jobs" detail="Across all workers">
          <NumberField label="Concurrent jobs" value={data.streams} save={(streams) => set({ streams })} />
        </Line>
        <Line
          title="Concurrent preparations"
          detail="Across all viewers. Set to 0 to disable early buffering."
        >
          <NumberField
            label="Concurrent preparations"
            min={0}
            max={16}
            value={data.max_preparations}
            save={(max_preparations) => set({ max_preparations })}
          />
        </Line>
        <Line title="Encode ahead" detail="Seconds of video to prepare in advance">
          <NumberField
            label="Encode ahead"
            value={data.ahead}
            min={12}
            max={300}
            save={(ahead) => set({ ahead })}
          />
        </Line>
      </div>
      <h2>Playback history</h2>
      <div className="admin-box">
        <Line title="Viewing summaries" detail="Days to keep each viewing. Zero keeps it indefinitely.">
          <NumberField
            label="Viewing summary days"
            min={0}
            max={36500}
            value={data.history_days}
            save={(history_days) => set({ history_days })}
          />
        </Line>
        <Line
          title="Event details"
          detail="Days to keep timeline events. Zero keeps them until the summary expires."
        >
          <NumberField
            label="Event detail days"
            min={0}
            max={36500}
            value={data.event_days}
            save={(event_days) => set({ event_days })}
          />
        </Line>
      </div>
      <h2>Encoder preference</h2>
      <p>Used when workers have equal priority. Enable devices under Workers.</p>
      <div className="admin-box">
        {data.order.map((kind, i) => (
          <Line
            title={
              <>
                <span className="dim">{i + 1}</span> {kind}
              </>
            }
            key={kind}
          >
            <Btn disabled={!i} click={() => set({ order: move(data.order, i, i - 1) })}>
              <ArrowUp size={16} /> Up
            </Btn>
            <Btn disabled={i === 2} click={() => set({ order: move(data.order, i, i + 1) })}>
              <ArrowDown size={16} /> Down
            </Btn>
          </Line>
        ))}
      </div>
      <h2>Library</h2>
      <div className="admin-box">
        <Line title="Rescan interval" detail="Minutes between full directory checks">
          <NumberField
            label="Scan minutes"
            value={data.scan_minutes}
            max={1440}
            save={(scan_minutes) => set({ scan_minutes })}
          />
        </Line>
        <Line title="Seek previews" detail="Extract one frame every 10 seconds for timeline scrubbing.">
          <Toggle
            label="Seek previews"
            checked={data.previews}
            onChange={() => set({ previews: !data.previews })}
          />
        </Line>
        <Line
          title="Detect intros and credits"
          detail="Check episode chapters and compare recurring audio during library scans."
        >
          <Toggle
            label="Detect intros and credits"
            checked={data.detect_segments}
            onChange={() => set({ detect_segments: !data.detect_segments })}
          />
        </Line>
        <Line title="Download missing subtitles">
          <Toggle
            label="Download missing subtitles"
            checked={data.subtitles}
            onChange={() => set({ subtitles: !data.subtitles })}
          />
        </Line>
      </div>
      <Line title="Subtitle language">
        <Dropdown
          label="Language"
          value={data.language === 'sv' ? 'Swedish' : 'English'}
          options={['Swedish', 'English']}
          onChange={(s) => set({ language: s === 'Swedish' ? 'sv' : 'en' })}
        />
      </Line>
    </>
  )
}
function IntegrationTest({ credential }: { credential: string }) {
  const [status, set] = useState<'idle' | 'running' | 'ok' | 'failed'>('idle')
  const [error, fail] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const width = useRef(0)
  useLayoutEffect(() => {
    const el = button.current!
    const next = el.offsetWidth
    if (width.current && width.current !== next && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.animate([{ width: width.current + 'px' }, { width: next + 'px' }], {
        duration: 240,
        easing: 'ease-in-out',
      })
    }
    width.current = next
  }, [status])
  useEffect(() => {
    if (status !== 'ok' && status !== 'failed') return
    const timer = setTimeout(() => set('idle'), 3000)
    return () => clearTimeout(timer)
  }, [status])
  async function test() {
    if (status !== 'idle') return
    set('running')
    const minimum = minimumSpin()
    try {
      await api('admin', { action: 'test', id: credential })
      await minimum
      set('ok')
    } catch (e) {
      await minimum
      fail(message(e))
      set('failed')
    }
  }
  const Icon = { idle: Activity, running: LoaderCircle, ok: Check, failed: CircleAlert }[status]
  const label = { idle: 'Test', running: 'Testing', ok: 'Connected', failed: error }[status]
  return (
    <button
      ref={button}
      className="admin-button test-action"
      onClick={test}
      aria-live="polite"
      aria-busy={status === 'running'}
      aria-disabled={status !== 'idle'}
      data-state={status}
    >
      <span key={status}>
        <Icon size={16} className={status === 'running' ? 'spin' : undefined} />
        {label}
      </span>
    </button>
  )
}
function IntegrationCard({
  name,
  detail,
  enabled,
  children,
  controls,
}: {
  name: 'TMDB' | 'OpenSubtitles' | 'FFmpeg'
  detail: string
  enabled: boolean
  children?: ReactNode
  controls?: ReactNode
}) {
  const status =
    name === 'FFmpeg'
      ? enabled
        ? 'Previews enabled'
        : 'Previews disabled'
      : enabled
        ? 'Configured'
        : 'Not configured'
  return (
    <section className="admin-box integration" aria-label={name}>
      <div className="integration-mark" data-service={name} aria-hidden />
      <div className="integration-body">
        <Line
          title={
            <span className="integration-name">
              {name}
              <span className={'status-chip' + (enabled ? ' positive' : '')}>{status}</span>
            </span>
          }
          detail={detail}
        >
          {controls}
        </Line>
        {children}
      </div>
    </section>
  )
}

function Integration({
  name,
  detail,
  keys,
  data,
  run,
}: {
  name: 'TMDB' | 'OpenSubtitles'
  detail: string
  keys: string[]
  data: Data
  run: Run
}) {
  const [edit, show] = useState(false)
  const configured = data.integrations[keys[0]].set
  const needsKey = keys.some((key) => {
    const field = data.integrations[key]
    return !field.locked && !field.editable
  })
  return (
    <IntegrationCard
      name={name}
      detail={detail}
      enabled={configured}
      controls={
        <div className="service-actions">
          {configured && <IntegrationTest credential={keys[0]} />}
          <Btn click={() => show(!edit)}>
            {edit ? <X size={16} /> : <Settings2 size={16} />}
            {edit ? 'Close' : 'Configure'}
          </Btn>
        </div>
      }
    >
      {edit && needsKey && (
        <div className="config-field">
          <Line
            title="Browser editing unavailable"
            detail="Set KINO_SECRET_KEY on the server to encrypt saved credentials."
          />
        </div>
      )}
      {edit &&
        keys.map((key) => {
          const info = data.integrations[key]
          return (
            <div key={key} className="config-field">
              <Line
                title={key}
                detail={
                  info.locked
                    ? 'Managed by environment'
                    : info.error
                      ? 'Credential could not be decrypted'
                      : info.set
                        ? 'Saved securely'
                        : 'Not set'
                }
              >
                {info.locked ? (
                  <Lock size={16} />
                ) : (
                  info.editable && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault()
                        const f = e.currentTarget
                        if (await run('credential', key, new FormData(f).get('key'))) {
                          f.reset()
                        }
                      }}
                    >
                      <input
                        name="key"
                        type="password"
                        autoComplete="new-password"
                        aria-label={key}
                        placeholder="Enter value"
                        required
                      />
                      <button className="admin-button">
                        <Save size={16} />
                        Save
                      </button>
                      {info.set && (
                        <button
                          type="button"
                          className="admin-button"
                          onClick={() => run('credential', key, '')}
                        >
                          <Eraser size={16} />
                          Clear
                        </button>
                      )}
                    </form>
                  )
                )}
              </Line>
            </div>
          )
        })}
    </IntegrationCard>
  )
}
type History = { live?: Live; previous?: Live; samples: Sample[] }

// Keep the first gauges immediately. Only rates need a previous counter.
function measure(live: Live, previous?: Live): Sample {
  const nodes: Sample['nodes'] = {}
  for (const id of ['', ...Object.keys(live.workers)]) {
    const current = id ? live.workers[id].usage : live.server
    if (!current?.total) continue
    const prev = id ? previous?.workers[id]?.usage : previous?.server
    const work = live.sessions.filter((s) => working(s) && (!id || s.worker === id))
    nodes[id] = measurements(current, prev, live.time - (previous?.time ?? live.time), work)
  }
  return { time: live.time, nodes }
}

function ActivityView({
  expandedSessions,
  history,
  workers,
  disconnected,
}: {
  history: History
  expandedSessions: Set<string>
  workers?: Worker[]
  disconnected: boolean
}) {
  const { live } = history
  const sessions = live?.sessions
  const preparing = sessions?.filter((s) => s.preparation).length ?? 0
  return (
    <>
      <h2>
        Playback sessions{' '}
        <span className="count">
          {sessions ? sessions.length - preparing : disconnected ? '—' : <Skeleton width="1em" />}
        </span>
        {preparing > 0 && <span className="count"> {preparing} preparing</span>}
      </h2>
      <SessionList sessions={sessions} busy={!live && !disconnected}>
        {!live && disconnected ? (
          <Line title="Live updates unavailable" />
        ) : sessions?.length === 0 ? (
          <Line title="Nothing playing" detail="Active streams and transcodes appear here." />
        ) : (
          <>
            <div className="session-cols column-headings">
              <span>Title / viewer</span>
              <span>Processing</span>
              <span>Playback</span>
              <span>Position</span>
              <span className="rate">To viewer</span>
            </div>
            {!live && (
              <div className="session-row" aria-hidden="true">
                <div className="session-cols session-line">
                  <span className="session-media">
                    <Skeleton width="75%" />
                  </span>
                  <span className="client">
                    <Skeleton width="60%" />
                  </span>
                  <span className="method">
                    <Skeleton width="70%" />
                  </span>
                  <span className="position">
                    <Skeleton width="80%" />
                  </span>
                  <span className="rate">
                    <Skeleton width="70%" />
                  </span>
                </div>
              </div>
            )}
            {live?.sessions.map((s) => (
              <SessionRow
                expandedSessions={expandedSessions}
                key={s.id}
                s={s}
                now={live.time}
                previous={history.previous}
              />
            ))}
          </>
        )}
      </SessionList>
      <h2>Workers</h2>
      <div className="admin-box" aria-busy={!workers}>
        {!workers && <PendingLine />}
        {workers?.length === 0 && <Line title="No workers enrolled" />}
        {workers?.map((w) => (
          <Line
            key={w.id}
            title={
              <span className="worker-name">
                {w.name}
                <WorkerStatus online={live && !!live.workers[w.id]} disconnected={disconnected} />
              </span>
            }
          >
            {sessions ? (
              <span className="reveal">
                {sessions.filter((s) => s.worker === w.id && working(s)).length} / {w.policy.limit} jobs
              </span>
            ) : disconnected ? (
              '—'
            ) : (
              <Skeleton width="5em" />
            )}
          </Line>
        ))}
        <a className="line" href="#admin/workers">
          Manage workers <ChevronRight size={16} />
        </a>
      </div>
    </>
  )
}

function Resources({
  history,
  workers,
  disconnected,
}: {
  history: History
  workers: Worker[]
  disconnected: boolean
}) {
  const [id, select] = useState('')
  const names = ['Server', ...workers.map((w) => w.name + ' · ' + w.id.slice(0, 6))]
  const index = workers.findIndex((w) => w.id === id)
  const worker = workers[index]
  const { live, samples } = history
  const key = worker?.id ?? ''
  const node = key ? live?.workers[key]?.usage : live?.server
  const offline = key && live && !live.workers[key]
  return (
    <>
      <div className="admin-section-heading metrics-source">
        <Dropdown
          label="Metrics source"
          options={names}
          value={names[index + 1]}
          renderOption={(name) => <Metadata parts={name.split(' · ')} />}
          onChange={(name) => select(workers[names.indexOf(name) - 1]?.id ?? '')}
        />
      </div>
      {offline ? (
        <div className="admin-box">
          <Line
            title={worker.name + ' is offline'}
            detail="Measurements resume when this worker reconnects."
          />
        </div>
      ) : (
        <Performance
          key={key}
          machine={{
            id: key,
            name: names[index + 1],
            memory: node?.total ? Math.ceil(node.total / 1e9) : undefined,
            hasGpu: node?.total
              ? node.gpu.some((g) => g.encode !== null || g.decode !== null)
              : !!worker?.inventory.devices?.some((d) => d.kind !== 'CPU'),
          }}
          samples={samples}
          disconnected={disconnected}
        />
      )}
    </>
  )
}
type Match = { id: number; title: string; year: number | null; poster: string | null; runtime: number | null }
function Review({
  row,
  run,
  tmdb,
  preload,
}: {
  row: Data['review'][number]
  run: Run
  tmdb: boolean
  preload: boolean
}) {
  const [id, path, info] = row,
    m: Media = JSON.parse(info)
  const [edit, show] = useState(false)
  const [title, setTitle] = useState(m.title)
  const [year, setYear] = useState(m.year?.toString() ?? '')
  const [query, search] = useState<{ title: string; year: number | null }>()
  const [matches, list] = useState<Match[]>()
  const [saving, save] = useState(false)
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const feedback = useRef<HTMLDivElement>(null)
  const lastHeight = useRef<number>(undefined)
  const eligible = m.duration > 0
  const numbering = tmdb && !!m.tmdb && m.issue === 'Check episode numbering'
  // Warm the first rows and any other row the administrator approaches.
  // The dialog reads the row's result directly, including on reopen.
  const prepare = useCallback(() => {
    if (!numbering && tmdb && eligible && !query) search({ title: m.title, year: m.year })
  }, [tmdb, eligible, query, m.title, m.year, numbering])
  useEffect(() => {
    if (preload) prepare()
  }, [preload, prepare])
  useLayoutEffect(() => {
    const node = feedback.current
    const from = lastHeight.current
    const to = node?.offsetHeight
    lastHeight.current = to
    if (
      !node ||
      from === undefined ||
      to === undefined ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return
    const motion = node.animate(
      [
        { height: from + 'px', opacity: 0 },
        { height: to + 'px', opacity: 1 },
      ],
      { duration: 240, easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)' },
    )
    return () => motion.cancel()
  }, [edit, matches, error])
  useEffect(() => {
    if (!query || !tmdb) return
    let alive = true
    wait(true)
    fail('')
    api<Match[]>('admin', { action: 'matches', id, ...query })
      .then((results) => {
        if (alive) list(results)
      })
      .catch((e) => {
        if (alive) {
          list(undefined)
          fail(message(e))
        }
      })
      .finally(() => {
        if (alive) wait(false)
      })
    return () => {
      alive = false
    }
  }, [tmdb, id, query])
  async function identify(match?: Match) {
    save(true)
    fail('')
    const data = match
      ? { title: match.title, year: match.year, tmdb: match.id }
      : { title, year: Number(year) || null }
    if (await run('resolve', id, data)) show(false)
    else fail('Could not save this match. Check the title and try again.')
    save(false)
  }
  return (
    <>
      <tr>
        <td>
          <strong>{path}</strong>
        </td>
        <td className="subtle">{m.issue}</td>
        <td>
          {eligible && (
            <div className="cell-actions">
              <button
                className="admin-button"
                onPointerEnter={prepare}
                onFocus={prepare}
                onClick={() => {
                  if (numbering) search(undefined)
                  prepare()
                  show(true)
                }}
              >
                <Pencil size={16} /> Identify
              </button>
            </div>
          )}
        </td>
      </tr>
      {edit && (
        <Dialog
          title={
            numbering && !query
              ? 'Episode numbering'
              : !isSeriesItem(m)
                ? 'Identify movie'
                : 'Identify series'
          }
          close={() => show(false)}
        >
          <small>
            <Metadata parts={[path, Math.round(m.duration / 60) + ' min']} />
          </small>
          {numbering && !query && <EpisodeOptions key={id} id={id} run={run} close={() => show(false)} />}
          {numbering && !query && (
            <button className="text-link" onClick={() => search({ title, year: Number(year) || null })}>
              <ScanSearch size={16} /> Identify a different series
            </button>
          )}
          {(!numbering || query) && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (tmdb) search({ title, year: Number(year) || null })
                else void identify()
              }}
            >
              <div className="match-fields">
                <label>
                  Title
                  <input
                    name="title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    required
                    maxLength={299}
                  />
                </label>
                <label>
                  Year
                  <input
                    type="number"
                    value={year}
                    onChange={(e) => setYear(e.target.value)}
                    min={1800}
                    max={9999}
                  />
                </label>
              </div>
              {tmdb && (
                <button className="button primary" disabled={saving || !title.trim()} aria-busy={pending}>
                  <BusyIcon icon={ScanSearch} size={17} />
                  Search TMDB
                </button>
              )}
              <div ref={feedback} className="match-feedback" aria-live="polite">
                {error && <p role="alert">{error}</p>}
                {tmdb && matches && (
                  <div className="match-results">
                    {!matches.length && (
                      <small>No matches found. Try another title or leave the year blank.</small>
                    )}
                    {matches.map((match) => (
                      <button
                        key={match.id}
                        disabled={saving || pending}
                        type="button"
                        onClick={() => identify(match)}
                      >
                        {match.poster ? <img src={match.poster} alt="" /> : <Clapperboard size={24} />}
                        <span>
                          {match.title}
                          <small>
                            <Metadata
                              parts={[
                                match.year,
                                match.runtime && match.runtime + ' min',
                                'TMDB ' + match.id,
                              ]}
                            />
                          </small>
                        </span>
                        <ChevronRight size={17} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type={tmdb ? 'button' : 'submit'}
                className={tmdb ? 'button glass' : 'button primary'}
                disabled={saving || !title.trim()}
                onClick={tmdb ? () => identify() : undefined}
                aria-busy={saving}
              >
                <BusyIcon icon={Save} size={16} />
                {tmdb ? 'Save without TMDB' : 'Save'}
              </button>
            </form>
          )}
        </Dialog>
      )}
    </>
  )
}
function LibraryJobs({
  title,
  job,
  run,
  count,
}: {
  title: string
  job?: Live['job']
  run: Run
  count: number
}) {
  const active = job?.running || job?.queued.length
  return (
    <>
      <AdminTable
        title={title}
        actions={
          count || active ? (
            <LibraryActions job={job} run={run} />
          ) : (
            <a className="admin-button" href="#admin/sources">
              <FolderOpen size={16} /> Library sources
            </a>
          )
        }
        columns={['Job', 'Current file', 'Progress', 'Actions']}
        empty={active ? undefined : count ? 'No active jobs' : 'No folders to scan'}
      >
        {job?.running && (
          <tr key={job.id}>
            <td>
              <strong className="job-stage">
                {job.stage}
                {job.paused && (
                  <span className="status-chip" role="status">
                    Paused
                  </span>
                )}
              </strong>
              {typeof job.action === 'object' && <small>/{job.action.source}</small>}
            </td>
            <td className="subtle">{job.current || '—'}</td>
            <td>
              <div className="job-meter">
                {job.done} / {job.total} files
                <span className="progress">
                  <span style={{ width: (100 * job.done) / Math.max(job.total, 1) + '%' }} />
                </span>
              </div>
            </td>
            <td>
              <JobControls id={job.id} job={job} run={run} />
            </td>
          </tr>
        )}
        {job?.queued.map(({ id, action }) => (
          <tr key={id}>
            <td>
              {typeof action === 'object' ? (
                <>
                  <strong>Scan folder</strong>
                  <small>/{action.source}</small>
                </>
              ) : (
                <strong>{action === 'scan' ? 'Scan entire library' : 'Refresh metadata and previews'}</strong>
              )}
            </td>
            <td className="subtle">—</td>
            <td>Queued</td>
            <td>
              <JobControls id={id} run={run} />
            </td>
          </tr>
        ))}
      </AdminTable>
      {job?.error && <p role="alert">{job.error}</p>}
    </>
  )
}

export default function Admin({
  view,
  user,
  serverVersion,
}: {
  view: LibraryEntry
  user: string
  serverVersion: string
}) {
  const [, section, playout] = view.route.split('/')
  const page = section || 'activity'
  const showSkeletons = useLoadingDelay()
  const [data, set] = useState<Data>(),
    [history, append] = useState<History>({ samples: [] }),
    [error, fail] = useState(''),
    [drawer, toggle] = useState(false),
    [connectionWarning, setConnectionWarning] = useState('')
  const health = useSourceHealth(data?.sources)
  const disconnected = !!connectionWarning
  const run: Run = async (action, id, value) => {
    try {
      fail('')
      const r = await api<Data>('admin', {
        action,
        id,
        value,
        ...(action === 'resolve' ? (value as object) : {}),
      })
      set(r)
      return true
    } catch (e) {
      fail(message(e))
      return false
    }
  }
  useEffect(() => {
    const source = new EventSource('/api/events')
    source.onmessage = (e) => {
      const sample: Live = JSON.parse(e.data)
      setConnectionWarning('')
      append(({ live, samples }) => ({
        previous: live,
        live: sample,
        samples: [...samples.slice(-43199), measure(sample, live)],
      }))
    }
    source.onerror = () =>
      setConnectionWarning(
        source.readyState === EventSource.CLOSED
          ? 'Live updates disconnected'
          : 'Reconnecting to live updates…',
      )
    return () => source.close()
  }, [])
  useEffect(() => {
    run('')
  }, [page])
  useEffect(() => toggle(false), [view])
  const live = history.live,
    job = live?.job
  const running = job?.running,
    connected = live && Object.keys(live.workers).join()
  // A short scan can start and finish between two live updates.
  useEffect(() => {
    if (running !== undefined) run('')
  }, [job?.id, running, connected])
  const heading = pages.find((p) => p[0] === page)?.[1] ?? ''
  const table =
    page === 'history' || page === 'workers' || (data && ['sources', 'jobs', 'review'].includes(page))
  return (
    <div className={'admin' + (drawer ? ' menu-open' : '')} data-skeletons={showSkeletons}>
      {drawer && (
        <button aria-label="Close menu" className="drawer-background" onClick={() => toggle(false)} />
      )}
      <aside className="admin-rail" id="admin-menu">
        <Brand />
        <div className="side-links">
          <a href="#home">
            <ArrowLeft size={18} />
            Back to library
          </a>
          {pages.map(([slug, name, Icon, group]) => (
            <div key={slug}>
              {group && <small>{group}</small>}
              <a href={'#admin/' + slug} aria-current={page === slug ? 'page' : undefined}>
                <Icon size={18} />
                {name}
                {slug === 'sources' && health.warning && (
                  <TriangleAlert
                    className="warning"
                    size={18}
                    role="img"
                    aria-label="Source health warning"
                  />
                )}
                {slug === 'review' && !!data?.review.length && (
                  <span className="count">{data.review.length}</span>
                )}
              </a>
            </div>
          ))}
        </div>
        <ServerVersion version={serverVersion} />
      </aside>
      <div className="admin-workspace">
        <main key={page} className="admin-main">
          {connectionWarning && (
            <div className="update-warning warning" role="status">
              {connectionWarning}
            </div>
          )}
          <button
            className="icon-btn drawer-toggle"
            aria-label="Open menu"
            aria-expanded={drawer}
            aria-controls="admin-menu"
            onClick={() => toggle(!drawer)}
          >
            <Menu />
          </button>
          {!table && <h1>{heading}</h1>}
          {error && <p role="alert">{error}</p>}
          {page === 'performance' && (
            <Resources history={history} workers={data?.workers ?? []} disconnected={disconnected} />
          )}
          {!data && error ? (
            <Btn click={() => run('')}>
              <RefreshCw size={16} /> Try again
            </Btn>
          ) : page === 'history' ? (
            <PlaybackHistory
              id={playout}
              origin={view.playbackOrigin}
              viewers={data?.users.map((u) => u[1]) ?? []}
            />
          ) : page === 'activity' ? (
            <ActivityView
              expandedSessions={view.expandedSessions}
              history={history}
              workers={data?.workers}
              disconnected={disconnected}
            />
          ) : page === 'compatibility' ? (
            <Compatibility data={data} live={live} run={run} disconnected={disconnected} />
          ) : page === 'workers' ? (
            <Workers
              data={data}
              live={live}
              run={run}
              title={heading}
              error={error}
              disconnected={disconnected}
            />
          ) : (
            !data &&
            page !== 'performance' && (
              <div className="admin-box" aria-busy="true">
                <PendingLine />
                <PendingLine />
              </div>
            )
          )}
          {data && (
            <>
              {page === 'settings' && <Config data={data.settings} run={run} />}
              {page === 'sources' && (
                <LibrarySources
                  title={heading}
                  saved={data.sources}
                  health={health}
                  scan={(path, disabled) => (
                    <SourceScan path={path} job={job} run={run} disabled={disabled} />
                  )}
                  save={async (value) => {
                    fail('')
                    set(await api<Data>('admin', { action: 'sources', value }))
                  }}
                />
              )}
              {page === 'jobs' && (
                <LibraryJobs title={heading} job={job} run={run} count={data.sources.length} />
              )}
              {page === 'review' && (
                <AdminTable
                  title={heading}
                  actions={<NumberingRules rules={data.rules ?? []} run={run} />}
                  columns={['File', 'Issue', 'Actions']}
                  empty={!data.review.length ? 'No files need review' : undefined}
                >
                  {data.review.map((row, i) => (
                    <Review
                      key={row[0]}
                      preload={i < 2}
                      row={row}
                      run={run}
                      tmdb={data.integrations.TMDB_TOKEN.set}
                    />
                  ))}
                </AdminTable>
              )}
              {page === 'users' && (
                <>
                  <div className="admin-section-heading">
                    <h2>Library access</h2>
                    <TicketButton action="invite" run={run} />
                  </div>
                  <div className="admin-box">
                    {data.users.map(([id, name, admin, suspended]) => (
                      <Line
                        key={id}
                        title={name}
                        detail={suspended ? 'Suspended' : admin ? 'Administrator' : 'Viewer'}
                      >
                        {user !== id && (
                          <>
                            <Btn click={() => run('role', id)}>
                              {admin ? <UserRound size={16} /> : <ShieldCheck size={16} />}
                              {admin ? 'Make viewer' : 'Make admin'}
                            </Btn>
                            <Btn click={() => run('suspend', id)}>
                              {suspended ? <UserCheck size={16} /> : <UserX size={16} />}
                              {suspended ? 'Restore' : 'Suspend'}
                            </Btn>
                            <TicketButton action="recover" id={id} disabled={suspended} run={run} />
                          </>
                        )}
                      </Line>
                    ))}
                  </div>
                  <PendingLinks
                    links={data.tickets}
                    cancel={(id) => run('cancel', id)}
                    rename={async (id, name) =>
                      set(await api<Data>('admin', { action: 'rename-invite', id, name }))
                    }
                  />
                </>
              )}
              {page === 'integrations' && (
                <>
                  <Integration
                    name="TMDB"
                    detail="Metadata and backdrop artwork"
                    keys={['TMDB_TOKEN']}
                    data={data}
                    run={run}
                  />
                  <Integration
                    name="OpenSubtitles"
                    detail="Subtitle search and downloads"
                    keys={['OPENSUBTITLES_API_KEY', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD']}
                    data={data}
                    run={run}
                  />
                  <IntegrationCard
                    name="FFmpeg"
                    detail="Local covers and timeline thumbnails"
                    enabled={data.settings.previews}
                  />
                </>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  )
}
