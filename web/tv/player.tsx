import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Activity, ArrowLeft, Check, ClosedCaption, Pause, Play, SlidersHorizontal } from 'lucide-react'
import { episode, type Media } from '../src/api'
import { episodeName } from '../src/catalog'
import { audioLabel, subtitleLabel } from '../src/media-labels'
import { CaptionsLayer, type Cue } from '../src/captions'
import type { Preferences } from '../src/settings'
import { labels, vtt, type Plan } from '../shared/playback'
import type { TVClient } from './client'
import type { Platform } from './platforms/platform'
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
}
const clock = (time: number) =>
  [Math.floor(time / 3600), Math.floor(time / 60) % 60, Math.floor(time) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')

export function Player({ platform, client, media: m, start, prefs, back }: Props) {
  const [request, open] = useState({ position: start, quality: prefs.quality, audio: 0 })
  const [info, show] = useState<{ plan: Plan; engine: string; quality: string }>()
  const [error, fail] = useState(''),
    [loading, wait] = useState(true),
    [paused, pause] = useState(false)
  const [panel, set] = useState(''),
    [visible, reveal] = useState(true),
    [position, time] = useState(start)
  const [seek, skip] = useState<number>()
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
  const end = useRef(back)
  end.current = back
  const hide = useRef(0)
  function wake() {
    reveal(true)
    clearTimeout(hide.current)
    hide.current = window.setTimeout(() => reveal(false), 4500)
  }
  useEffect(() => {
    wait(true)
    time(request.position)
    show(undefined)
    wake()
    const active = begin(
      client,
      platform,
      m,
      host.current!,
      { ...request, previous: previous.current },
      {
        info: (plan, engine, quality) => {
          previous.current = plan.stream.id
          show({ plan, engine, quality })
        },
        position: time,
        waiting: (value) => {
          wait(value)
          if (!value) fail('')
        },
        error: (text) => {
          fail(text)
          wait(false)
          set('')
        },
        end: () => end.current(),
      },
    )
    session.current = active
    suspended.current = false
    if (wasPaused.current) active.pause(true)
    const unsubscribe = platform.lifecycle((visible) => {
      if (!visible) {
        wasPaused.current = true
        suspended.current = true
        active.close()
        skip(undefined)
        wait(false)
        pause(true)
      }
    })
    return () => {
      unsubscribe()
      clearTimeout(hide.current)
      active.close()
    }
  }, [request, client, platform, m])
  useEffect(() => {
    let active = true
    subtitle([])
    warn(false)
    if (sub >= 0)
      client
        .asset('assets/' + m.id + '/sub' + sub + '.vtt')
        .then((blob) => blob.text())
        .then((text) => {
          if (active) subtitle(vtt(text))
        })
        .catch(() => {
          if (active) warn(true)
        })
    return () => {
      active = false
    }
  }, [sub, m.id, client])
  useEffect(() => {
    if (seek === undefined) return
    const timer = setTimeout(() => {
      skip(undefined)
      open((prev) => ({ ...prev, position: seek }))
    }, 380)
    return () => clearTimeout(timer)
  }, [seek])
  const displayed = visible || paused || !!panel || seek !== undefined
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
    const root = panel ? controls.current?.querySelector('aside') : controls.current
    const first =
      root?.querySelector<HTMLElement>('[aria-pressed=true],[data-start]') || root?.querySelector('button')
    first?.focus()
  }, [panel, displayed, error])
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
  useEffect(() =>
    platform.subscribe((key) => {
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
      if (!displayed) wakeTimeline.current = ['up', 'left', 'right', 'rewind', 'forward'].includes(key)
      wake()
      if (key === 'play' || key === 'pause' || key === 'toggle') {
        toggle(key === 'toggle' ? !paused : key === 'pause')
        return
      }
      const returnButton = root.querySelector<HTMLElement>('.playback-back')
      const timeline = root.querySelector<HTMLElement>('[data-remote]')
      if (returnButton && document.activeElement === returnButton) {
        if (key === 'select') goBack()
        if (key === 'down') {
          const target = root.querySelector<HTMLElement>('aside button') || timeline
          target?.focus()
        }
        return
      }
      if (panel) {
        const menu = root.querySelector('aside')
        if (key === 'up' && document.activeElement === menu?.querySelector('button')) returnButton?.focus()
        else if (menu) move(key, menu)
        return
      }
      const transport =
        document.activeElement?.hasAttribute('data-remote') || !displayed || seek !== undefined
      if (key === 'rewind' || key === 'forward' || (transport && (key === 'left' || key === 'right'))) {
        if (suspended.current) {
          toggle(false)
          return
        }
        const delta = key === 'rewind' || key === 'left' ? -10 : 10
        session.current?.pause(true)
        skip((prev) => Math.max(0, Math.min(m.duration - 1, (prev ?? position) + delta)))
      } else if (key === 'select' && transport) toggle(!paused)
      else if (key === 'up') {
        const target = document.activeElement === timeline ? returnButton : timeline
        target?.focus()
      } else if (key === 'down') root.querySelector<HTMLElement>('[data-start]')?.focus()
      else if (displayed) move(key, root)
    }),
  )
  const pos = seek ?? position,
    s = info?.plan.stream
  const panels = [
    { label: 'Subtitles', Icon: ClosedCaption, enabled: sub >= 0 && !subError },
    { label: 'Quality', Icon: SlidersHorizontal },
    { label: 'Info', Icon: Activity },
  ]
  const chooser = (label: string, active: boolean, action: () => void) => (
    <button
      key={label}
      aria-pressed={active}
      onClick={() => {
        action()
        set('')
        wake()
      }}
    >
      {label}
      {active && <Check />}
    </button>
  )
  return (
    <div className="player">
      <div className="surface" ref={host} />
      <CaptionsLayer
        prefs={prefs}
        language={sub < 0 ? 'Off' : m.subtitles[sub]}
        cues={cues}
        time={position}
      />
      {loading && !error && (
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
                retry={() => open({ ...request, position, quality: 'Auto' })}
              />
              <button onClick={back}>
                <ArrowLeft />
                Back
              </button>
            </div>
          </div>
        ) : (
          displayed && (
            <>
              <button className="playback-back" onClick={goBack}>
                <ArrowLeft /> Back
              </button>
              <div className="controls">
                {panel && (
                  <aside aria-label={panel}>
                    {panel === 'Subtitles' ? (
                      <>
                        <h2>Subtitles</h2>
                        {chooser('Off', sub === -1, () => choose(-1))}
                        {m.subtitles.map((name, i) =>
                          chooser(i + 1 + ' · ' + subtitleLabel(name), sub === i, () => choose(i)),
                        )}
                      </>
                    ) : panel === 'Quality' ? (
                      <>
                        <h2>Playback quality</h2>
                        {['Auto', ...(info?.plan.options || [])].map((q) =>
                          chooser(labels[q] || q, q === info?.quality, () =>
                            open({ ...request, position, quality: q }),
                          ),
                        )}
                        {m.audio.length > 1 && (
                          <>
                            <h2>Audio</h2>
                            {m.audio.map((track, i) =>
                              chooser(i + 1 + ' · ' + audioLabel(track), request.audio === i, () =>
                                open({ ...request, position, audio: i }),
                              ),
                            )}
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <h2>Playback info</h2>
                        <p>
                          {info?.engine} · {s?.mode}
                        </p>
                        <p>
                          {m.width} × {m.height} · {m.video.toUpperCase()} · {m.container.toUpperCase()}
                        </p>
                        {s?.worker && (
                          <p>
                            {s.pipeline.encoder} · {s.speed.toFixed(1)}× · {Math.round(s.buffer)} s ahead
                          </p>
                        )}
                        <button
                          onClick={() => {
                            set('')
                            wake()
                          }}
                        >
                          <ArrowLeft />
                          Back
                        </button>
                      </>
                    )}
                  </aside>
                )}
                <div className="transport">
                  <h2>
                    {m.title} {episode(m)}
                    {m.episode != null && ' · ' + episodeName(m)}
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
                    <span style={{ width: (100 * pos) / m.duration + '%' }} />
                  </span>
                  <div className="tools">
                    <button data-start aria-label={paused ? 'Play' : 'Pause'} onClick={() => toggle(!paused)}>
                      {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
                    </button>
                    <small>
                      {clock(pos)} / {clock(m.duration)}
                    </small>
                    {panels.map(({ label, Icon, enabled }) => (
                      <button
                        key={label}
                        aria-label={label}
                        aria-expanded={panel === label}
                        data-enabled={enabled}
                        onClick={(event) => {
                          opener.current = event.currentTarget
                          set(panel === label ? '' : label)
                          wake()
                        }}
                      >
                        <Icon />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )
        )}
      </div>
    </div>
  )
}
