import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  Ban,
  CirclePause,
  CirclePlay,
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
  ListChecks,
  LoaderCircle,
  Lock,
  Menu,
  Plug,
  Server,
  Settings2,
  Users,
  X,
} from 'lucide-react'
import { api, type Media, type Stream, date, message } from './api'
import { Dropdown } from './dropdown'
import { Brand } from './brand'
import { BusyIcon } from './busy-icon'
import { ActionDialog, CopyButton, Dialog } from './dialog'
import { Toggle } from './toggle'
import { Performance, type Metrics } from './performance'
import { SessionRow, working } from './playback'
import { codecLabel } from './media-labels'
import { move } from './settings'

type Settings = {
  order: string[]
  streams: number
  ahead: number
  scan_minutes: number
  previews: boolean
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
  review: [string, string, string, boolean][]
  media: string
  integrations: Record<string, { set: boolean; locked: boolean; editable: boolean; error: boolean }>
}
type Usage = {
  cpu: number
  memory: number
  total: number
  read: number
  received: number
  sent: number
  gpu: { id: string; encode: number | null; decode: number | null }[]
}
type LibraryAction = 'scan' | 'refresh'
type Live = {
  time: number
  server: Usage
  workers: Record<string, { usage: Usage; inventory: Inventory; probing: boolean }>
  sessions: Stream[]
  job: {
    queued: LibraryAction | null
    action: LibraryAction
    current: string
    stage: string
    done: number
    total: number
    error: string
    paused: boolean
    running: boolean
  }
}
type Run = (action: string, id?: string, value?: unknown) => Promise<boolean>
const pages = [
  ['activity', 'Activity', Activity, 'Server'],
  ['performance', 'Performance', Gauge],
  ['workers', 'Workers', Server],
  ['compatibility', 'Compatibility', Cpu],
  ['jobs', 'Library jobs', ListChecks, 'Library'],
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

function LibraryActions({ job, run }: { job?: Live['job']; run: Run }) {
  const [pending, begin] = useJobFeedback<LibraryAction>(job)
  const active = pending ?? (job?.running ? job.action : job?.queued)
  return (
    <>
      {job?.running && (
        <Btn click={() => run('pause')}>
          {job.paused ? <CirclePlay size={16} /> : <CirclePause size={16} />}
          {job.paused ? 'Resume' : 'Pause'}
        </Btn>
      )}
      <Btn busy={active === 'scan'} disabled={!!active} click={() => begin('scan', run('scan'))}>
        <BusyIcon icon={ScanSearch} size={16} />
        Scan library
      </Btn>
      <Btn busy={active === 'refresh'} disabled={!!active} click={() => begin('refresh', run('refresh'))}>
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
            detail={(label ? 'Invite · ' : '') + 'Expires ' + date(expiry)}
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
  return (
    <>
      <span className="device-name">
        {device.name}
        <button
          className="icon-btn"
          type="button"
          aria-label={'Probe details for ' + device.name}
          onClick={() => show(true)}
        >
          <Info size={16} />
        </button>
      </span>
      {info && (
        <Dialog title="Probe details" close={() => show(false)}>
          <p>
            {device.name} · {device.kind}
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

function WorkerStatus({ online }: { online?: boolean }) {
  const label = online === undefined ? 'Connecting' : online ? 'Online' : 'Offline'
  return (
    <span key={label} className={'status-chip' + (online ? ' positive' : '')}>
      {label}
    </span>
  )
}
function Workers({ data, live, run, compat }: { data: Data; live?: Live; run: Run; compat: boolean }) {
  const [revoking, revoke] = useState<Worker>()
  return (
    <>
      {revoking && (
        <ActionDialog
          title="Revoke worker access?"
          action="Revoke"
          icon={Ban}
          close={() => revoke(undefined)}
          submit={async () => {
            await api('admin', { action: 'revoke', id: revoking.id })
            void run('')
          }}
        >
          <p>
            Disconnect <strong>{revoking.name}</strong> and stop its current jobs. It will need a new token to
            rejoin.
          </p>
        </ActionDialog>
      )}
      {!compat && (
        <Line title="Worker enrollment" detail="A join token can be used once within 10 minutes.">
          <TicketButton action="worker" run={run} />
        </Line>
      )}
      {!data.workers.length && <p>No workers enrolled.</p>}
      {data.workers.map((w) => {
        const liveWorker = live?.workers[w.id],
          inv = liveWorker?.inventory ?? w.inventory,
          p = w.policy
        const set = (patch: Partial<Worker['policy']>) => run('policy', w.id, { ...p, ...patch })
        return (
          <section className="worker" key={w.id}>
            <h2>
              {w.name}
              <WorkerStatus online={live && !!liveWorker} />
            </h2>
            {!compat && (
              <div className="admin-box">
                <Line title="Accept new jobs" detail={w.id + ' · Certificate expires ' + date(w.expires)}>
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
                  <ProbeButton worker={liveWorker} id={w.id} run={run} />
                  <Btn click={() => revoke(w)}>
                    <Ban size={16} />
                    Revoke
                  </Btn>
                </Line>
              </div>
            )}
            {compat && (
              <small>
                Runtime probes · AAC {inv.audio ? 'available' : 'unavailable'} · HDR to SDR{' '}
                {inv.hdr ? 'available' : 'unavailable'}
              </small>
            )}
            {inv.devices?.map((d) => {
              const r = p.devices[d.id] ?? { enabled: false, limit: 2, disabled: [] }
              const rule = (patch: Partial<Rule>) =>
                set({ devices: { ...p.devices, [d.id]: { ...r, ...patch } } })
              return (
                <div key={d.id} className="admin-box device">
                  <Line
                    title={<DeviceName device={d} />}
                    detail={
                      d.kind +
                      ' · ' +
                      (d.hardware_scale
                        ? 'Hardware scaling'
                        : d.scaling
                          ? 'CPU scaling'
                          : 'Scaling unavailable') +
                      ' · ' +
                      d.id
                    }
                  >
                    {!compat && (
                      <>
                        <small>Capacity</small>
                        <NumberField
                          label={d.kind + ' capacity'}
                          value={r.limit}
                          save={(limit) => rule({ limit })}
                        />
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
                      <div className="codec-row">
                        <small>Codec</small>
                        <small>Decode</small>
                        <small>Encode</small>
                        <small>Allow</small>
                      </div>
                      {['h264', 'hevc', 'hevc10', 'vp9', 'av1', 'mpeg2video'].map((codec) => (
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
            })}
          </section>
        )
      })}
    </>
  )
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
      <h2>Encoder preference</h2>
      <p>Used when workers have equal priority. Enable devices under Workers.</p>
      <div className="admin-box">
        {data.order.map((kind, i) => (
          <Line title={i + 1 + ' · ' + kind} key={kind}>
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
  return (
    <IntegrationCard
      name={name}
      detail={detail}
      enabled={data.integrations[keys[0]].set}
      controls={
        <div className="service-actions">
          <IntegrationTest credential={keys[0]} />
          <Btn click={() => show(!edit)}>
            {edit ? <X size={16} /> : <Settings2 size={16} />}
            {edit ? 'Close' : 'Configure'}
          </Btn>
        </div>
      }
    >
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
                      : !info.editable
                        ? 'Set KINO_SECRET_KEY on the server to edit credentials'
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
type Sample = Record<string, Metrics>
type History = { live?: Live; previous?: Live; samples: Sample[] }

// Keep two full snapshots for the activity table. Only chart values need a day of history.
function measure(a: Live, b: Live): Sample {
  const result: Sample = {}
  for (const key of ['', ...Object.keys(b.workers)]) {
    const prev = key ? a.workers[key]?.usage : a.server
    const curr = key ? b.workers[key]?.usage : b.server
    if (!curr || !prev) continue
    const seconds = Math.max(1, b.time - a.time),
      delta = (k: 'sent' | 'received' | 'read') => Math.max(0, curr[k] - prev[k]) / seconds / 1e6
    const work = b.sessions.filter((s) => working(s) && (!key || s.worker === key))
    result[key] = {
      out: delta('sent') * 8,
      incoming: delta('received') * 8,
      cpu: curr.cpu,
      memory: curr.memory / 1e9,
      read: delta('read'),
      encode: Math.max(0, ...curr.gpu.map((g) => g.encode ?? 0)),
      decode: Math.max(0, ...curr.gpu.map((g) => g.decode ?? 0)),
      speed: work.reduce((n, s) => n + s.speed, 0),
      buffer: Math.max(0, ...work.map((s) => s.buffer)),
    }
  }
  return result
}
function Resources({ history, workers }: { history: History; workers: Worker[] }) {
  const [id, select] = useState('Server')
  const names = ['Server', ...workers.map((w) => w.name + ' · ' + w.id.slice(0, 6))]
  const key = workers[names.indexOf(id) - 1]?.id ?? ''
  const { live: last, samples } = history
  const node = key ? last?.workers[key]?.usage : last?.server
  const data = samples.map((sample) => sample[key]).filter(Boolean)
  return (
    <>
      <div className="admin-section-heading">
        <small>History collected while Administration is open</small>
        <Dropdown label="Metrics source" options={names} value={id} onChange={select} />
      </div>
      {node && data.length >= 2 ? (
        <Performance
          key={id}
          machine={{
            name: id,
            memory: Math.ceil(node.total / 1e9),
            gpu: key ? 'Worker' : 'Host',
            hasGpu: node.gpu.some((g) => g.encode !== null),
          }}
          tick={data.length - 1}
          start={last!.time * 1000 - (data.length - 1) * 2000}
          loads={data}
        />
      ) : (
        <p>{node ? 'Collecting measurements…' : 'No measurements available'}</p>
      )}
    </>
  )
}
function Review({ row, run }: { row: Data['review'][number]; run: Run }) {
  const [id, path, info, available] = row,
    m: Media = JSON.parse(info)
  const [edit, show] = useState(false)
  return (
    <>
      <Line title={path} detail={available ? m.issue : 'Media file unavailable'}>
        {available && m.duration > 0 && (
          <Btn click={() => show(!edit)}>
            <Pencil size={16} />
            Identify
          </Btn>
        )}
      </Line>
      {edit && (
        <form
          className="line"
          onSubmit={(e) => {
            e.preventDefault()
            const d = new FormData(e.currentTarget)
            run('resolve', id, { title: d.get('title'), year: Number(d.get('year')) || null })
          }}
        >
          <input name="title" defaultValue={m.title} required />
          <input name="year" type="number" defaultValue={m.year ?? ''} placeholder="Year" />
          <button className="admin-button">
            <Save size={16} />
            Save
          </button>
        </form>
      )}
    </>
  )
}
export default function Admin({ page, user }: { page: string; user: string }) {
  const [data, set] = useState<Data>(),
    [history, append] = useState<History>({ samples: [] }),
    [error, fail] = useState(''),
    [drawer, toggle] = useState(false),
    [online, connect] = useState(false)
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
      connect(true)
      append(({ live, samples }) => ({
        previous: live,
        live: sample,
        samples: live ? [...samples.slice(-43199), measure(live, sample)] : [],
      }))
    }
    source.onerror = () => connect(false)
    return () => source.close()
  }, [])
  useEffect(() => {
    run('')
    toggle(false)
  }, [page])
  const live = history.live,
    job = live?.job
  const running = job?.running,
    connected = live && Object.keys(live.workers).join()
  useEffect(() => {
    if (running !== undefined) run('')
  }, [running, connected])
  const heading = pages.find((p) => p[0] === page)?.[1]
  return (
    <div className={'admin' + (drawer ? ' menu-open' : '')}>
      {drawer && (
        <button aria-label="Close menu" className="drawer-background" onClick={() => toggle(false)} />
      )}
      <aside className="admin-rail">
        <Brand />
        <div className="side-links">
          {pages.map(([slug, name, Icon, group]) => (
            <div key={slug}>
              {group && <small>{group}</small>}
              <a href={'#admin/' + slug} aria-current={page === slug ? 'page' : undefined}>
                <Icon size={18} />
                {name}
                {slug === 'review' && !!data?.review.length && (
                  <span className="count">{data.review.length}</span>
                )}
              </a>
            </div>
          ))}
        </div>
        <a className="return-link" href="#home">
          <ArrowLeft size={17} />
          Back to library
        </a>
      </aside>
      <div className="admin-workspace">
        <div className="admin-bar">
          <button className="icon-btn drawer-toggle" onClick={() => toggle(!drawer)}>
            <Menu />
          </button>
          <div className="admin-path">
            <strong>Administration</strong>
            <ChevronRight size={14} />
            {heading}
          </div>
          <span key={String(online)} className={'live-status ' + (online ? 'positive' : 'dim')}>
            <i />
            {online ? 'Live' : 'Connecting'}
          </span>
        </div>
        <main className="admin-main">
          <h1>{heading}</h1>
          {error && <p role="alert">{error}</p>}
          {data && (
            <>
              {page === 'activity' && (
                <>
                  <h2>
                    Playback sessions <span className="count">{live?.sessions.length}</span>
                  </h2>
                  <div className="admin-box">
                    {!live?.sessions.length && (
                      <Line title="Nothing playing" detail="Active streams and transcodes appear here." />
                    )}
                    {!!live?.sessions.length && (
                      <div className="session-cols column-headings">
                        <span>Title / viewer</span>
                        <span>Processing</span>
                        <span>Playback</span>
                        <span>Position</span>
                        <span className="rate">To viewer</span>
                      </div>
                    )}
                    {live?.sessions.map((s) => (
                      <SessionRow key={s.id} s={s} now={live.time} previous={history.previous} />
                    ))}
                  </div>
                  <h2>Workers</h2>
                  <div className="admin-box">
                    {data.workers.map((w) => (
                      <Line
                        key={w.id}
                        title={
                          <span className="worker-name">
                            {w.name}
                            <WorkerStatus online={live && !!live.workers[w.id]} />
                          </span>
                        }
                      >
                        {live?.sessions.filter((s) => s.worker === w.id && working(s)).length} /{' '}
                        {w.policy.limit} jobs
                      </Line>
                    ))}
                    <a className="line" href="#admin/workers">
                      Manage workers <ChevronRight size={16} />
                    </a>
                  </div>
                </>
              )}
              {page === 'performance' && <Resources history={history} workers={data.workers} />}
              {(page === 'workers' || page === 'compatibility') && (
                <Workers data={data} live={live} run={run} compat={page === 'compatibility'} />
              )}
              {page === 'settings' && <Config data={data.settings} run={run} />}
              {page === 'jobs' && (
                <>
                  <div className="admin-box">
                    <Line
                      title={job?.queued && !job.running ? 'Queued' : job?.stage || 'Library'}
                      detail={job?.current || data.media}
                    >
                      <LibraryActions job={job} run={run} />
                    </Line>
                    {job && (
                      <div className="job-meter">
                        <small>
                          {job.done} / {job.total} files
                        </small>
                        <span className="progress">
                          <span style={{ width: (100 * job.done) / Math.max(job.total, 1) + '%' }} />
                        </span>
                      </div>
                    )}
                  </div>
                  {job?.error && <p role="alert">{job.error}</p>}
                </>
              )}
              {page === 'review' && (
                <div className="admin-box">
                  {data.review.map((row) => (
                    <Review key={row[0]} row={row} run={run} />
                  ))}
                  {!data.review.length && <Line title="No files need review" />}
                </div>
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
