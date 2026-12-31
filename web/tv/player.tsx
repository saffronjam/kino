import { PlaybackSession } from '../shared/playback-session'
import { Photo } from './library'
import { PlaybackTrace } from '../shared/playback-trace'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  Check,
  ClosedCaption,
  LockKeyhole,
  Pause,
  Play,
  SlidersHorizontal,
} from 'lucide-react'
import { episode, isSeriesItem, type Media } from '../src/api'
import { episodeName } from '../src/catalog'
import { EpisodePrompt, useEpisodeHandoff, useEpisodeTransition } from '../shared/up-next'
import { StreamOptions } from '../shared/stream-options'
import { subtitleLabel } from '../src/media-labels'
import { PlaybackFacts } from '../src/playback'
import { CaptionsLayer, type Cue } from '../src/captions'
import type { Preferences } from '../src/settings'
import { vtt, type Plan } from '../shared/playback'
import type { TVClient } from './client'
import type { Key, Platform } from './platforms/platform'
import { move } from './navigation'
import { RetryButton } from './retry'
import { begin } from './session'

type Props = {
  platform: Platform
  client: TVClient
  media: Media
  start: number
  prefs: Preferences
  back: () => void
  next?: Media
  finish: (next?: Media) => void
}
type Seek = {
  key: Key
  from: number
  target: number
  phase: 'held' | 'released' | 'applied'
}

function changeLabel(change: number) {
  const seconds = Math.round(Math.abs(change))
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  const sign = seconds === 0 ? '' : change < 0 ? '−' : '+'
  return (
    sign +
    (minutes ? minutes + 'm' : '') +
    (minutes && rest ? ' ' : '') +
    (rest || !minutes ? rest + 's' : '')
  )
}
const clock = (time: number) =>
  [Math.floor(time / 3600), Math.floor(time / 60) % 60, Math.floor(time) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')

export function Player(props: Props) {
  const handoff = useEpisodeHandoff(props.media.id, props.finish)
  return (
    <PlaybackSession
      key={props.media.id}
      start={props.start}
      artwork={<Photo client={props.client} item={props.media} eager />}
      back={props.back}
      remote={(listener) => props.platform.subscribe(listener)}
    >
      {(start, expire) => <Stream {...props} {...handoff} start={start} expire={expire} />}
    </PlaybackSession>
  )
}

function Stream({
  platform,
  client,
  media: m,
  start,
  startHidden,
  advanceTo,
  prefs,
  back,
  next,
  finish,
  expire,
}: Props & ReturnType<typeof useEpisodeHandoff> & { expire: (position: number) => void }) {
  const [trace] = useState(() => new PlaybackTrace())
  const [request, open] = useState({ position: start, quality: prefs.quality, audio: 0 })
  const [info, show] = useState<{ plan: Plan; engine: string; quality: string; buffer?: number }>()
  const [error, fail] = useState(''),
    [loading, wait] = useState(true),
    [paused, pause] = useState(false)
  const [panel, set] = useState(''),
    [visible, reveal] = useState(!startHidden),
    [position, time] = useState(start)
  const sample = useEffectEvent((kind: 'suspend' | 'subtitle' | 'subtitle_error', value?: number) =>
    trace.event(kind, position, value),
  )
  const [locked, lock] = useState(false)
  const [seek, skip] = useState<Seek>()
  const lastStep = useRef(0)
  const pending = seek?.phase === 'applied' ? undefined : seek
  const pos = pending?.target ?? position
  const [sub, choose] = useState(() =>
    m.subtitles.findIndex((s) =>
      prefs.subtitles === 'Off'
        ? false
        : prefs.subtitles === 'Swedish'
          ? /^(sv|swe)/i.test(s)
          : /^en/i.test(s),
    ),
  )
  const [cues, subtitle] = useState<Cue[]>([]),
    [subError, warn] = useState(false)
  useLayoutEffect(() => {
    document.body.classList.add('playing')
    return () => document.body.classList.remove('playing')
  }, [])
  const host = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const wakeTimeline = useRef(false)
  const session = useRef<ReturnType<typeof begin>>(undefined)
  const wasPaused = useRef(false)
  const suspended = useRef(false)
  const previous = useRef<string>(undefined)
  const [autoplay, setAutoplay] = useState(true)
  const transition = useEpisodeTransition(loading)
  const upNext = useEffectEvent(() => (autoplay ? next : undefined))
  const ended = useEffectEvent((following?: Media, selectedAt?: number) => {
    if (following) transition.advance(() => advanceTo(following, selectedAt))
    else finish()
  })
  const handoff = useEffectEvent(back)
  const hide = useRef(0)
  function wake() {
    reveal(true)
    clearTimeout(hide.current)
    if (!wasPaused.current) hide.current = window.setTimeout(() => reveal(false), 4500)
  }
  useEffect(() => {
    if (!startHidden) wake()
    return () => clearTimeout(hide.current)
  }, [startHidden])
  useEffect(() => {
    wait(true)
    time(request.position)
    const active = begin(
      client,
      platform,
      m,
      host.current!,
      { ...request, previous: previous.current },
      trace,
      {
        info: (plan, engine, quality, buffer) => {
          previous.current = plan.stream.id
          show({ plan, engine, quality, buffer })
        },
        position: time,
        waiting: (value) => {
          wait(value)
          if (!value) fail('')
        },
        error: (text) => {
          skip(undefined)
          fail(text)
          wait(false)
          set('')
        },
        expire,
        upNext,
        end: ended,
        handoff,
      },
    )
    session.current = active
    suspended.current = false
    if (wasPaused.current) active.pause(true)
    const unsubscribe = platform.lifecycle((visible) => {
      if (!visible) {
        wasPaused.current = true
        sample('suspend')
        suspended.current = true
        active.close()
        skip(undefined)
        wait(false)
        pause(true)
        wake()
      }
    })
    return () => {
      unsubscribe()
      active.close()
    }
  }, [request, client, platform, m, trace, expire])
  useEffect(() => {
    let active = true
    sample('subtitle', sub)
    subtitle([])
    warn(false)
    if (sub >= 0)
      client
        .asset('assets/' + m.id + '/sub' + sub + '.vtt')
        .then(({ blob }) => blob.text())
        .then((text) => {
          if (active) subtitle(vtt(text))
        })
        .catch(() => {
          if (active) {
            sample('subtitle_error', sub)
            warn(true)
          }
        })
    return () => {
      active = false
    }
  }, [sub, m.id, client])
  useEffect(() => {
    if (!seek) return
    if (seek.phase === 'applied') {
      const timer = setTimeout(() => skip(undefined), 650)
      return () => clearTimeout(timer)
    }
    // Wait for release so the initial key-repeat delay doesn't start a
    // stream halfway through a hold. Some remotes can lose a keyup.
    const timer = setTimeout(
      () => {
        // Hand off the target in one render, before dropping the preview.
        trace.event('seek', seek.from, seek.target)
        time(seek.target)
        skip({ ...seek, phase: 'applied' })
        open((prev) => ({ ...prev, position: seek.target }))
      },
      seek.phase === 'held' ? 1200 : 300,
    )
    return () => clearTimeout(timer)
  }, [seek, trace])
  const displayed = visible || !!panel
  useLayoutEffect(() => {
    if (!displayed && !error) return
    if (wakeTimeline.current) {
      wakeTimeline.current = false
      const timeline = controls.current?.querySelector<HTMLElement>('[data-remote]')
      if (timeline) return timeline.focus()
    }
    if (!panel && !error && opener.current?.isConnected) {
      opener.current.focus()
      opener.current = null
      return
    }
    if (!panel && controls.current?.contains(document.activeElement)) return
    const root = panel ? controls.current?.querySelector('aside') : controls.current
    const first =
      root?.querySelector<HTMLElement>('[aria-pressed=true],[data-start]') || root?.querySelector('button')
    first?.focus()
  }, [panel, displayed, error])
  function focusTimeline() {
    wakeTimeline.current = !displayed
    wake()
    if (displayed) controls.current?.querySelector<HTMLElement>('[data-remote]')?.focus()
  }
  function toggle(next: boolean) {
    if (next === paused) return
    wasPaused.current = next
    if (suspended.current && !next) open({ ...request, position })
    else session.current?.pause(next)
    pause(next)
    wake()
  }
  function goBack() {
    if (!panel) return back()
    set('')
    wake()
  }
  function cycleInfo() {
    if (!locked && panel !== 'Info') set('Info')
    else {
      lock(!locked)
      set('')
    }
    wake()
  }
  function changeStream(options: { quality: string } | { audio: number }) {
    // A track change during the seek debounce can apply both in one request.
    skip(undefined)
    time(pos)
    if ('audio' in options) trace.event('audio', pos, options.audio)
    else trace.event('quality', pos)
    open({ ...request, position: pos, ...options })
  }
  const onKey = useEffectEvent((key: Key, heldMs: number) => {
    if (transition.leaving.current) return
    if (key === 'stop') {
      back()
      return
    }
    if (key === 'back') {
      goBack()
      return
    }
    const root = controls.current
    if (!root) return
    if (error) {
      move(key, root)
      return
    }
    const prompt = root.querySelector<HTMLElement>('.up-next:not([inert])')
    if (prompt && (prompt.contains(document.activeElement) || (!displayed && key === 'up'))) {
      if (key === 'down') return focusTimeline()
      if (['up', 'left', 'right', 'select'].includes(key)) {
        move(key, prompt)
        return
      }
    }
    if (!displayed) {
      if (seek?.phase === 'applied') skip(undefined)
      wakeTimeline.current = ['up', 'left', 'right', 'rewind', 'forward'].includes(key)
    }
    wake()
    // Reveal the playhead before treating a direction as a seek.
    if (!displayed && (key === 'left' || key === 'right')) return
    if (key === 'play' || key === 'pause' || key === 'toggle') {
      toggle(key === 'toggle' ? !paused : key === 'pause')
      return
    }
    if (panel === 'Info') {
      if (key === 'select') return cycleInfo()
      opener.current = null
      set('')
    } else if (panel) {
      const menu = root.querySelector('aside')
      if (menu) move(key, menu)
      return
    }
    const timeline = root.querySelector<HTMLElement>('[data-remote]')
    const transport = document.activeElement === timeline || !displayed
    if (key === 'rewind' || key === 'forward' || (transport && (key === 'left' || key === 'right'))) {
      if (suspended.current) {
        toggle(false)
        return
      }
      const now = performance.now()
      if (heldMs > 0 && now - lastStep.current < 180) return
      lastStep.current = now
      const step = heldMs >= 2200 ? 60 : heldMs >= 900 ? 30 : 10
      const delta = key === 'rewind' || key === 'left' ? -step : step
      const target = Math.max(0, Math.min(m.duration - 1, pos + delta))
      if (target === pos) return
      timeline?.focus()
      session.current?.pause(true)
      skip({ key, from: pending?.from ?? position, target, phase: 'held' })
    } else if (key === 'select' && transport) toggle(!paused)
    else if (key === 'up') {
      if (timeline && document.activeElement === timeline) {
        if (prompt) prompt.querySelector('button')?.focus()
        else reveal(false)
      } else timeline?.focus()
    } else if (key === 'down') root.querySelector<HTMLElement>('[data-start]')?.focus()
    else if (displayed) move(key, root)
  })
  const onRelease = useEffectEvent((key: Key) => {
    skip((current) =>
      current?.key === key && current.phase === 'held' ? { ...current, phase: 'released' } : current,
    )
  })
  useEffect(() => platform.subscribe(onKey, onRelease), [platform])
  const s = info?.plan.stream
  const popup = panel || (locked ? 'Info' : '')
  const progress = m.duration > 0 ? pos / m.duration : 0
  const panels = [
    { label: 'Subtitles', Icon: ClosedCaption, enabled: sub >= 0 && !subError },
    { label: 'Quality', Icon: SlidersHorizontal },
    { label: 'Info', Icon: Activity },
  ]
  const chooser = (label: string, index: number) => (
    <button
      key={index}
      aria-pressed={sub === index}
      onClick={() => {
        if (sub !== index) choose(index)
        set('')
        wake()
      }}
    >
      {label}
      {sub === index && <Check />}
    </button>
  )
  return (
    <div className="player">
      <div className="surface" ref={host} />
      {transition.shade}
      <CaptionsLayer
        prefs={prefs}
        language={sub < 0 ? 'Off' : m.subtitles[sub]}
        cues={cues}
        time={position}
      />
      {loading && !paused && !error && (
        <div className="center absolute">
          <span className="spinner" role="status" />
        </div>
      )}
      <div ref={controls}>
        {error ? (
          <div className="center absolute error">
            <h2>Couldn’t play {m.title}</h2>
            <div className="tools">
              <RetryButton
                busy={loading}
                error={error}
                retry={() => {
                  wake()
                  trace.event('retry', position)
                  open({ ...request, position, quality: 'Auto' })
                }}
              />
              <button onClick={back}>
                <ArrowLeft />
                Back
              </button>
            </div>
          </div>
        ) : (
          <div className="playback-overlay" data-visible={displayed} data-info={locked}>
            {!loading && !pending && !panel && (
              <EpisodePrompt
                tv
                controls={displayed}
                segments={s?.segments}
                next={autoplay ? next : undefined}
                duration={m.duration}
                position={position}
                skip={(target) => {
                  trace.event('skip_intro', position, target)
                  skip(undefined)
                  time(target)
                  open({ ...request, position: target })
                  if (displayed) focusTimeline()
                }}
                play={() => session.current?.complete(position)}
                cancel={() => {
                  setAutoplay(false)
                  focusTimeline()
                }}
              />
            )}
            {popup && (
              <aside
                aria-label={popup}
                className={popup === 'Info' ? 'playback-info' : undefined}
                data-dim={popup === 'Info' && locked && !paused && !loading && !pending}
              >
                {panel === 'Subtitles' ? (
                  <>
                    <h2>Subtitles</h2>
                    {chooser('Off', -1)}
                    {m.subtitles.map((name, i) => chooser(subtitleLabel(name), i))}
                  </>
                ) : panel === 'Quality' ? (
                  <StreamOptions
                    heading="h2"
                    options={info?.plan.options ?? []}
                    quality={info?.quality ?? request.quality}
                    tracks={m.audio}
                    audio={request.audio}
                    change={changeStream}
                    close={() => {
                      set('')
                      wake()
                    }}
                  />
                ) : (
                  <>
                    <h2>Playback info{locked && <LockKeyhole aria-label="Locked" />}</h2>
                    {s && info ? (
                      <PlaybackFacts
                        stream={s}
                        engine={info.engine}
                        buffer={info.buffer}
                        subtitle={subError ? 'Unavailable' : m.subtitles[sub]}
                      />
                    ) : (
                      <p>Opening stream…</p>
                    )}
                  </>
                )}
              </aside>
            )}
            <div className="controls" inert={!displayed}>
              <div className="transport" data-seeking={!!seek}>
                <h2>
                  {m.title}{' '}
                  {isSeriesItem(m) && (
                    <>
                      <span className="transport-code">{episode(m)}</span> {episodeName(m)}
                    </>
                  )}
                </h2>
                {subError && <p role="alert">Subtitles unavailable</p>}
                <span
                  className="progress"
                  data-remote
                  tabIndex={0}
                  role="slider"
                  aria-label="Seek"
                  aria-valuemin={0}
                  aria-valuemax={m.duration}
                  aria-valuenow={Math.floor(pos)}
                >
                  <span className="elapsed" style={{ transform: 'scaleX(' + progress + ')' }} />
                  <span className="playhead" style={{ transform: 'translateX(' + 100 * progress + '%)' }}>
                    {seek && <output>{changeLabel(seek.target - seek.from)}</output>}
                  </span>
                </span>
                <div className="tools">
                  <button data-start aria-label={paused ? 'Play' : 'Pause'} onClick={() => toggle(!paused)}>
                    {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
                  </button>
                  <small>
                    {clock(pos)} / {clock(m.duration)}
                  </small>
                  {panels.map(({ label, Icon, enabled }) =>
                    label === 'Subtitles' && !m.subtitles.length ? null : (
                      <button
                        key={label}
                        aria-label={label}
                        aria-expanded={popup === label}
                        data-locked={label === 'Info' && locked}
                        aria-description={label === 'Info' && locked ? 'Locked' : undefined}
                        data-enabled={enabled}
                        onClick={(event) => {
                          opener.current = label === 'Info' && locked ? null : event.currentTarget
                          if (label === 'Info') return cycleInfo()
                          set(panel === label ? '' : label)
                          wake()
                        }}
                      >
                        <Icon />
                        {label === 'Info' && locked && <LockKeyhole className="info-lock" />}
                      </button>
                    ),
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
