import { Metadata } from '../shared/metadata'
import { ArtworkImage } from './artwork'
import { Component, createRef, type ReactNode, useId, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { type Stream } from './api'
import { audioFormat, codecLabel, containerLabel, subtitleLabel } from './media-labels'

export const clock = (s: number) =>
  new Date(Math.max(0, s) * 1000).toISOString().slice(s < 3600 ? 14 : 11, 19)
export const working = (s: Stream) => Boolean(s.worker && ['starting', 'running'].includes(s.state))
const mb = (n: number) => (n / 1e6).toFixed(1) + ' MB'
const rate = (bytes: number, seconds: number) =>
  ((bytes * 8) / 1e6 / Math.max(1, seconds)).toFixed(1) + ' Mbps'
export const average = (s: Stream, now: number) => rate(s.bytes, now - s.opened)
export function Facts({ rows, label }: { rows: Record<string, ReactNode>; label?: string }) {
  return (
    <dl aria-label={label}>
      {Object.entries(rows).map(
        ([k, v]) =>
          v && (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ),
      )}
    </dl>
  )
}
function transcodeSpeed(s: Stream) {
  if (s.mode !== 'Transcode' && s.mode !== 'Audio transcode') return ''
  if (s.state === 'done') return 'Complete'
  return s.speed > 0 ? s.speed.toFixed(1) + '×' : 'Measuring…'
}
export function formats(s: Stream) {
  const p = s.pipeline
  const video = codecLabel(p.video) + (p.hdr ? ' HDR' : '')
  return {
    Source: <Metadata parts={[p.height + 'p', video, containerLabel(p.container)]} />,
    Output: p.copy_video ? (
      'Video unchanged'
    ) : (
      <Metadata parts={[p.output_height + 'p', 'H.264', p.video_kbps / 1000 + ' Mbps']} />
    ),
    Audio: p.audio ? (
      <Metadata parts={[...audioFormat(p.audio, p.channels), !p.copy_audio && '→ AAC stereo']} />
    ) : (
      'None'
    ),
    Encoder: p.encoder,
    'Transcode speed': transcodeSpeed(s),
    'Decode & scale': p.filters,
    'Tone mapping': p.hdr && !p.copy_video ? 'HDR → SDR' : '',
  }
}

export function PlaybackFacts({
  stream: s,
  engine,
  buffer,
  subtitle,
}: {
  stream: Stream
  engine?: string
  buffer?: number
  subtitle?: string
}) {
  return (
    <Facts
      rows={{
        Mode: s.mode,
        Player: engine || '',
        ...formats(s),
        [engine ? 'TV buffer' : 'Browser buffer']: buffer === undefined ? '' : buffer.toFixed(1) + ' s',
        'Server buffer': s.worker ? s.buffer.toFixed(1) + ' s' : '',
        'Average delivery': s.bytes ? average(s, Date.now() / 1000) : 'Measuring…',
        Subtitles: subtitle ? subtitleLabel(subtitle) : 'Off',
      }}
    />
  )
}

export function PlaybackTitle({ title }: { title: string }) {
  const episode = title.match(/^(.+) · (S\d+E\d+)(?: · (.+))?$/)
  if (!episode) return title
  return (
    <>
      {episode[1]} <span className="episode-code">{episode[2]}</span> {episode[3]}
    </>
  )
}

type SessionListProps = { sessions?: Stream[]; busy: boolean; children: ReactNode }

function sessionLayout(box: HTMLElement) {
  const { top, height } = box.getBoundingClientRect()
  const rows = new Map(
    Array.from(
      box.querySelectorAll<HTMLElement>('.session-row'),
      (row) => [row, row.getBoundingClientRect().top - top] as const,
    ),
  )
  return { height, rows }
}

type SessionLayout = ReturnType<typeof sessionLayout> | null

// Read the actual on-screen positions before React inserts or removes rows.
// Ordinary progress updates and the row disclosure keep their own transitions.
export class SessionList extends Component<SessionListProps, unknown, SessionLayout> {
  private box = createRef<HTMLDivElement>()
  private motion: Animation[] = []

  getSnapshotBeforeUpdate(previous: SessionListProps): SessionLayout {
    const { sessions, busy } = this.props
    if (
      busy === previous.busy &&
      sessions?.length === previous.sessions?.length &&
      !sessions?.some((s, i) => s.id !== previous.sessions?.[i].id)
    )
      return null
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    return sessionLayout(this.box.current!)
  }

  componentDidUpdate(_props: SessionListProps, _state: unknown, before: SessionLayout) {
    if (!before) return
    for (const animation of this.motion) animation.cancel()
    this.motion = []
    const box = this.box.current!
    const after = sessionLayout(box)
    const timing = { duration: 260, easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)' }
    if (before.height !== after.height)
      this.motion.push(
        box.animate([{ height: before.height + 'px' }, { height: after.height + 'px' }], timing),
      )
    for (const [row, top] of after.rows) {
      const from = before.rows.get(row)
      if (from !== undefined && from !== top)
        this.motion.push(
          row.animate([{ transform: 'translateY(' + (from - top) + 'px)' }, { transform: 'none' }], timing),
        )
    }
  }

  render() {
    return (
      <div ref={this.box} className="admin-box" aria-busy={this.props.busy}>
        {this.props.children}
      </div>
    )
  }
}

export function SessionRow({
  expandedSessions,
  s,
  now,
  previous,
}: {
  s: Stream
  now: number
  expandedSessions: Set<string>
  previous?: { time: number; sessions: Stream[] }
}) {
  const [opened, expand] = useState(() => expandedSessions.has(s.playout))
  function toggle() {
    if (opened) expandedSessions.delete(s.playout)
    else expandedSessions.add(s.playout)
    expand(!opened)
  }
  const details = useId()
  const p = s.pipeline
  const sample = previous?.sessions.find((other) => other.id === s.id)
  const throughput = previous && sample ? rate(s.bytes - sample.bytes, now - previous.time) : '—'
  const label = s.preparation
    ? s.preparation.ready
      ? 'Prepared'
      : 'Preparing'
    : s.state === 'done'
      ? 'Ready'
      : s.state === 'running'
        ? 'Streaming'
        : s.state.charAt(0).toUpperCase() + s.state.slice(1)
  return (
    <div className="session-row">
      <button
        className="session-cols session-line"
        onClick={toggle}
        aria-expanded={opened}
        aria-controls={details}
        aria-label={'Inspect ' + s.title}
      >
        <span className="session-media">
          <ArtworkImage imageKey={s.cover} size={480} />
          <span>
            <strong>
              <PlaybackTitle title={s.title} />
            </strong>
            <small>{s.name}</small>
          </span>
        </span>
        <span className="client">
          <span>
            {p.worker_name || 'Server'}
            <small>{p.encoder || (s.worker ? 'HLS' : 'Original file')}</small>
          </span>
        </span>
        <span key={s.mode + s.state} className="method">
          <span className={s.worker ? 'warning' : 'positive'}>
            <i />
            {s.mode}
          </span>
          <small>
            {p.output_height}p {label}
          </small>
        </span>
        <span className="position">
          {s.preparation ? (
            <>From {clock(s.position)}</>
          ) : (
            <>
              {clock(s.position)} <span className="dim">/ {clock(s.duration)}</span>
              <span className="progress">
                <span style={{ width: (100 * s.position) / s.duration + '%' }} />
              </span>
            </>
          )}
        </span>
        <span className="rate">
          {s.preparation ? (
            '—'
          ) : (
            <>
              {throughput}
              <small>{mb(s.bytes)}</small>
            </>
          )}
        </span>
        <ChevronDown size={17} />
      </button>
      <div id={details} className="disclosure" inert={!opened}>
        <div>
          <div className="session-expanded">
            <div>
              <strong>{s.mode}</strong>
              <p>{p.decision}</p>
              {s.worker && s.reason && (
                <p>
                  <Metadata parts={s.reason.split(' · ')} />
                </p>
              )}
              {s.error && <p role="alert">{s.error}</p>}
              {!s.preparation && (
                <a className="text-link" href={'#admin/history/' + s.playout}>
                  Playback history <ChevronRight size={15} />
                </a>
              )}
              <a className="text-link" href={'#title/' + s.media}>
                View title <ChevronRight size={15} />
              </a>
            </div>
            <Facts rows={formats(s)} />
            <Facts
              rows={{
                'Average to viewer': average(s, now),
                'Sent to viewer': mb(s.bytes),
                'Worker input': s.worker ? (p.shared ? 'Shared storage' : 'Server ranges') : '',
                'Sent to worker': s.worker ? mb(s.source_bytes) : '',
                'From worker': s.worker ? mb(s.upload_bytes) : '',
                'Server buffer': s.worker ? s.buffer.toFixed(1) + ' s' : '',
                'Processing speed':
                  s.mode === 'Remux' && working(s) && s.speed ? s.speed.toFixed(1) + '×' : '',
              }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
