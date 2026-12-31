import { hlsFailure, mediaFailure } from '../shared/player-errors'
import { PlaybackTrace } from '../shared/playback-trace'
import { useEffect, useRef, useState, useEffectEvent } from 'react'
import {
  Activity,
  ArrowLeft,
  Check,
  ClosedCaption,
  LoaderCircle,
  Maximize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import Hls from 'hls.js'
import { type Media, api, episode, message } from './api'
import { CaptionsLayer, type Cue } from './captions'
import { clock, PlaybackFacts } from './playback'
import { audioLabel, subtitleLabel } from './media-labels'
import { BusyIcon } from './busy-icon'
import type { Preferences } from './settings'

import { type Plan, labels, vtt, bufferedAhead } from '../shared/playback'
import { capabilities as probe } from '../shared/capabilities'
export const capabilities = (m: Media, video: HTMLVideoElement) => probe(m, video, Hls.isSupported())
export { bufferedAhead, vtt } from '../shared/playback'
export default function Player({
  fromLibrary,
  m,
  prefs,
  restart,
  admin,
}: {
  fromLibrary?: boolean
  m: Media
  prefs: Preferences
  restart: boolean
  admin: boolean
}) {
  const [trace] = useState(() => new PlaybackTrace())
  const player = useRef<HTMLDivElement>(null),
    video = useRef<HTMLVideoElement>(null),
    engine = useRef<Hls | null>(null),
    current = useRef<Plan | null>(null)
  const pos = useRef(restart ? 0 : m.position),
    fallback = useRef(false),
    generation = useRef(0),
    attached = useRef(0),
    idle = useRef(0),
    offset = useRef<number | null>(null)
  const [plan, show] = useState<Plan>(),
    [browserBuffer, setBrowserBuffer] = useState(0),
    [time, setTime] = useState(pos.current),
    [error, fail] = useState(''),
    [retrying, retry] = useState(false),
    [warning, warn] = useState(''),
    [loading, load] = useState(true),
    [paused, pause] = useState(true),
    [volume, sound] = useState(1),
    [panel, open] = useState(''),
    [hidden, hide] = useState(false)
  const [audio, selectAudio] = useState(0),
    [quality, select] = useState(prefs.quality),
    [options, choices] = useState<string[]>([]),
    [hover, preview] = useState<number>(),
    [drag, dragTo] = useState<number>()
  const [sub, language] = useState(
      prefs.subtitles === 'Off'
        ? -1
        : m.subtitles.findIndex((s) =>
            s.toLowerCase().startsWith(prefs.subtitles === 'Swedish' ? 'sv' : 'en'),
          ),
    ),
    [cues, setCues] = useState<Cue[]>([])
  const back = () => {
    if (fromLibrary) history.back()
    else location.hash = 'title/' + m.id
  }
  useEffect(() => {
    trace.event('subtitle', pos.current, sub)
    let alive = true
    setCues([])
    if (sub >= 0)
      fetch('/api/assets/' + m.id + '/sub' + sub + '.vtt')
        .then((r) => {
          if (!r.ok) throw Error()
          return r.text()
        })
        .then((t) => {
          if (alive) setCues(vtt(t))
        })
        .catch(() => {
          if (alive) {
            trace.event('subtitle_error', pos.current, sub)
            warn('Could not load subtitles')
          }
        })
    return () => {
      alive = false
    }
  }, [sub, m.id, trace])
  const update = (t: number) => {
    pos.current = t
    setTime(t)
  }
  const stop = (id: string) =>
    api('heartbeat', { id, position: pos.current, stop: true, ...trace.take() }).catch(() => {})
  function attach(p: Plan) {
    const el = video.current!
    const version = generation.current
    const target = pos.current
    offset.current = null
    engine.current?.destroy()
    engine.current = null
    attached.current = version
    current.current = p
    show(p)
    const direct = p.stream.mode === 'Direct play'
    const active = () => current.current === p && generation.current === version
    const ready = async () => {
      if (!active()) return
      let start = p.offset
      const copiedSeek = target > 0 && !direct && p.stream.pipeline.copy_video
      if (copiedSeek) {
        // The worker has read the actual keyframe by the time metadata is available.
        try {
          let next: Plan
          do {
            next = await api<Plan>('heartbeat', { id: p.stream.id, position: target, ...trace.take() })
            if (!active() || next.stream.job !== p.stream.job) return
            if (next.stream.state === 'starting') await new Promise((resolve) => setTimeout(resolve, 100))
          } while (active() && next.stream.state === 'starting')
          if (!active()) return
          start = next.offset
        } catch (e) {
          if (active()) {
            retry(false)
            fail(message(e))
            load(false)
          }
          return
        }
      }
      const localTime = Math.max(0, target - start)
      if (localTime > 0) el.currentTime = localTime
      if (copiedSeek && localTime > 0) {
        // Server progress doesn't tell us which segments the browser has
        // appended. Wait for playable data at the seek point, even when the
        // first playlist is short. Bound the wait for native HLS and slow links.
        const minimum = Math.min(2, p.stream.duration - target - 0.2)
        const deadline = performance.now() + 6000
        while (
          active() &&
          !el.error &&
          bufferedAhead(el.buffered, Math.max(localTime, el.currentTime)) < minimum &&
          performance.now() < deadline
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        if (!active() || el.error) return
      }
      offset.current = start
      void el.play().catch((error) => {
        if (!active() || el.error) return
        if (error?.name !== 'AbortError') trace.event('player_error', pos.current, mediaFailure(null, error))
        pause(true)
        retry(false)
        fail('')
        load(false)
      })
    }
    el.onloadedmetadata = ready
    if (!direct && Hls.isSupported()) {
      trace.event('hls', target)
      const hls = new Hls({
        startPosition: 0,
        liveSyncDurationCount: 25,
        liveMaxLatencyDurationCount: Infinity,
        maxBufferLength: 35,
        backBufferLength: 20,
      })
      engine.current = hls
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!active() || engine.current !== hls) return
        trace.event('hls_error', pos.current, hlsFailure(data))
        if (data.fatal) {
          retry(false)
          fail('Stream interrupted. Retry from your current position.')
          load(false)
        }
      })
      hls.loadSource(p.url)
      hls.attachMedia(el)
    } else {
      trace.event('html', target)
      el.src = p.url
      el.load()
    }
  }
  async function start(q: string, a = audio, skip = false, isRetry = false) {
    const version = ++generation.current
    const position = pos.current
    if (isRetry) trace.event('retry', position)
    if (a !== audio) trace.event('audio', position, a)
    if (q !== quality) trace.event('quality', position)
    offset.current = null
    open('')
    load(true)
    if (isRetry) retry(true)
    else if (!retrying) fail('')
    warn('')
    video.current?.pause()
    const feedback = isRetry ? new Promise((resolve) => setTimeout(resolve, 600)) : undefined
    try {
      const caps = await capabilities(m, video.current!)
      if (skip || fallback.current) caps.direct = false
      const body = {
        media: m.id,
        resume: !restart && m.position > 0,
        position,
        audio: a,
        ...caps,
        forceTranscode: fallback.current,
        previous: current.current?.stream.id,
      }
      if (version !== generation.current) return
      let p: Plan
      try {
        p = await api<Plan>('play', { ...body, quality: q, ...trace.take() })
      } catch (e) {
        if (q === 'Auto' || current.current) throw e
        trace.event('fallback', position)
        p = await api<Plan>('play', { ...body, quality: 'Auto', ...trace.take() })
        warn('Preferred quality unavailable. Using Auto.')
        q = 'Auto'
      }
      if (version !== generation.current) {
        void stop(p.stream.id)
        return
      }
      choices(p.options)
      select(q)
      selectAudio(a)
      attach(p)
    } catch (e) {
      await feedback
      if (version === generation.current) {
        retry(false)
        load(false)
        fail(message(e))
      }
    }
  }
  function badMedia() {
    if (!current.current || attached.current !== generation.current || !video.current?.error) return
    trace.event('player_error', pos.current, mediaFailure(video.current.error))
    if (!fallback.current && current.current.stream.mode !== 'Transcode') {
      trace.event('fallback', pos.current)
      fallback.current = true
      void start('Auto', audio, true)
      return
    }
    load(false)
    retry(false)
    fail('This browser could not decode the stream.')
  }
  function seek(to: number) {
    const t = Math.max(0, Math.min(to, m.duration - 0.1))
    trace.event('seek', pos.current, t)
    update(t)
    if (current.current?.stream.mode === 'Direct play' && offset.current !== null)
      video.current!.currentTime = t
    else void start(quality)
  }
  function toggle() {
    if (error || offset.current === null) return
    const el = video.current!
    if (el.paused)
      void el.play().catch((error) => {
        if (!el.error && error?.name !== 'AbortError' && attached.current === generation.current)
          trace.event('player_error', pos.current, mediaFailure(null, error))
      })
    else el.pause()
  }
  function wake() {
    hide(false)
    clearTimeout(idle.current)
    idle.current = window.setTimeout(() => hide(true), 3200)
  }
  const begin = useEffectEvent(() => {
    void start(quality)
    wake()
  })
  useEffect(() => {
    if (panel !== 'info') return
    const sample = () => {
      const el = video.current
      setBrowserBuffer(el && offset.current !== null ? bufferedAhead(el.buffered, el.currentTime) : 0)
    }
    sample()
    const timer = window.setInterval(sample, 250)
    return () => clearInterval(timer)
  }, [panel])
  const dispose = useEffectEvent(() => {
    ++generation.current
    engine.current?.destroy()
    clearTimeout(idle.current)
  })
  const returnToTitle = useEffectEvent(back)
  const resumeOnWorker = useEffectEvent((next: Plan) => attach(next))
  const end = useEffectEvent(() => {
    if (current.current) {
      void stop(current.current.stream.id)
      current.current = null
    }
  })
  useEffect(() => {
    begin()
    const timer = setInterval(async () => {
      const p = current.current
      const version = generation.current
      if (!p || attached.current !== version) return
      const el = video.current
      const batch = trace.take(
        el && offset.current !== null ? bufferedAhead(el.buffered, el.currentTime) : undefined,
      )
      try {
        const next = await api<Plan>('heartbeat', {
          id: p.stream.id,
          position: pos.current,
          paused: el?.paused,
          ...batch,
        })
        if (current.current !== p || version !== generation.current) return
        if (next.handedOff) {
          end()
          returnToTitle()
          return
        }
        if (next.stream.state === 'error') {
          retry(false)
          load(false)
          fail(next.stream.error || 'Worker unavailable')
          return
        }
        if (next.stream.job !== p.stream.job) {
          fail('')
          warn('Switched worker. Resuming playback…')
          resumeOnWorker(next)
        } else show(next)
      } catch (e) {
        if (current.current === p && version === generation.current) {
          trace.retry(batch.events)
          trace.event('heartbeat_error', pos.current)
          retry(false)
          fail(message(e))
        }
      }
    }, 3000)
    window.addEventListener('pagehide', end)
    return () => {
      dispose()
      clearInterval(timer)
      window.removeEventListener('pagehide', end)
      end()
    }
  }, [m.id, trace])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      wake()
      if (e.key === 'Escape') {
        if (panel) open('')
        else if (!document.fullscreenElement) back()
      }
      if (error) return
      if (e.code === 'Space') {
        e.preventDefault()
        toggle()
      }
      if (e.target instanceof HTMLInputElement) return
      if (e.key === 'ArrowRight') seek(time + 10)
      if (e.key === 'ArrowLeft') seek(time - 10)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  function setVolume(v: number) {
    trace.event('volume', pos.current, v)
    video.current!.volume = v
    sound(v)
  }
  function menu(name: string) {
    open(panel === name ? '' : name)
  }
  const frame = Math.floor((hover || 0) / 10),
    sheet = Math.floor(frame / 100) + 1
  const s = plan?.stream
  const button = (name: string, checked: boolean, action: () => void, key: number | string = name) => (
    <button
      key={key}
      onClick={() => {
        if (!checked) action()
        open('')
      }}
    >
      {name}
      {checked && <Check size={16} />}
    </button>
  )
  return (
    <div
      ref={player}
      className={'player' + (hidden && !panel && !paused && !error ? ' quiet' : '')}
      onPointerMove={wake}
      onPointerDown={wake}
    >
      <video
        ref={video}
        className="frame"
        playsInline
        onPlaying={() => {
          if (offset.current === null) return
          fail('')
          retry(false)
          load(false)
          trace.event('playing', pos.current)
          pause(false)
        }}
        onPause={() => {
          if (offset.current !== null && current.current && !video.current?.ended) {
            trace.event('pause', pos.current)
            const batch = trace.take()
            void api('heartbeat', {
              id: current.current.stream.id,
              position: pos.current,
              paused: true,
              ...batch,
            }).catch(() => trace.retry(batch.events))
          }
          pause(true)
        }}
        onStalled={() => trace.event('stalled', pos.current)}
        onSeeked={() => trace.event('seeked', pos.current)}
        onCanPlay={() => {
          if (offset.current !== null) load(false)
        }}
        onWaiting={() => {
          trace.event('waiting', pos.current)
          load(true)
        }}
        onTimeUpdate={(e) => {
          if (offset.current !== null && e.currentTarget.readyState >= 1) {
            const el = e.currentTarget
            update(Math.min(m.duration, el.currentTime + offset.current))
            if (!el.paused && !el.seeking) trace.advanced(pos.current)
          }
        }}
        onEnded={() => {
          if (offset.current === null) return
          trace.event('ended', m.duration)
          update(m.duration)
          back()
        }}
        onError={badMedia}
      />
      <div
        className={'screen' + (error ? ' interrupted' : '')}
        onClick={() => (panel ? open('') : toggle())}
      />
      <CaptionsLayer prefs={prefs} language={m.subtitles[sub] || 'Off'} cues={cues} time={time} />
      <div className="play-header">
        <button className="icon-btn" aria-label="Exit player" onClick={back}>
          <ArrowLeft />
        </button>
        <div className="now-title">
          <strong>{m.title}</strong>
          <small>{[episode(m), m.episode_title].filter(Boolean).join(' · ')}</small>
        </div>
      </div>
      {error ? (
        <div className="player-error" role="alert">
          <p>{error}</p>
          <button
            className="button primary"
            aria-busy={retrying}
            disabled={retrying}
            onClick={() => start('Auto', audio, false, true)}
          >
            <BusyIcon icon={RotateCw} size={18} /> Retry with Auto
          </button>
        </div>
      ) : loading ? (
        <div className="seek-hint" role="status" aria-label="Buffering">
          <LoaderCircle className="spin" size={36} />
        </div>
      ) : (
        paused && (
          <button className="mid-play" onClick={toggle} aria-label="Continue playback">
            <Play size={34} fill="currentColor" />
          </button>
        )
      )}
      {warning && (
        <button className="toast" onClick={() => warn('')}>
          {warning}
          <X size={15} />
        </button>
      )}
      <div className="transport" hidden={!!error}>
        <div className="timeline">
          {hover !== undefined && (
            <div
              className="thumbnail"
              style={{ left: 'clamp(72px,' + (100 * hover) / m.duration + '%,100% - 72px)' }}
            >
              {sheet <= m.sheets && (
                <div
                  style={{
                    height: 81,
                    backgroundImage: 'url(/api/assets/' + m.id + '/sheet' + sheet + '.jpg)',
                    backgroundSize: '1000% 1000%',
                    backgroundPosition:
                      -(frame % 10) * 144 + 'px ' + -Math.floor((frame % 100) / 10) * 81 + 'px',
                  }}
                />
              )}
              <span>{clock(hover)}</span>
            </div>
          )}
          <input
            aria-label="Seek"
            type="range"
            min={0}
            step={0.1}
            max={m.duration}
            value={drag ?? time}
            style={{
              background:
                'linear-gradient(to right,var(--accent) ' +
                (100 * (drag ?? time)) / m.duration +
                '%,#ffffff50 0)',
            }}
            onChange={(e) => dragTo(+e.target.value)}
            onPointerUp={(e) => {
              seek(+e.currentTarget.value)
              dragTo(undefined)
            }}
            onKeyUp={(e) => {
              seek(+e.currentTarget.value)
              dragTo(undefined)
            }}
            onPointerMove={(e) => {
              const b = e.currentTarget.getBoundingClientRect()
              preview(Math.max(0, Math.min(m.duration, ((e.clientX - b.left) / b.width) * m.duration)))
            }}
            onPointerLeave={() => preview(undefined)}
          />
        </div>
        <div className="controls">
          <button aria-label={paused ? 'Play' : 'Pause'} onClick={toggle}>
            {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
          </button>
          <button className="jump" aria-label="Back 10 seconds" onClick={() => seek(time - 10)}>
            <RotateCcw />
            <span>10</span>
          </button>
          <button className="jump" aria-label="Forward 10 seconds" onClick={() => seek(time + 10)}>
            <RotateCw />
            <span>10</span>
          </button>
          <button aria-label="Mute" onClick={() => setVolume(volume ? 0 : 1)}>
            {volume ? <Volume2 /> : <VolumeX />}
          </button>
          <input
            className="volume"
            aria-label="Volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => setVolume(+e.target.value)}
          />
          <span className="timecode">
            {clock(time)} <span>/ {clock(m.duration)}</span>
          </span>
          <button
            className="playback-info"
            aria-label="Playback info"
            aria-expanded={panel === 'info'}
            onClick={() => menu('info')}
          >
            <Activity />
          </button>
          {m.subtitles.length > 0 && (
            <button
              className="cc"
              aria-label="Subtitles"
              aria-pressed={sub >= 0}
              onClick={() => menu('subs')}
            >
              <ClosedCaption />
            </button>
          )}
          <button aria-label="Playback quality" onClick={() => menu('quality')}>
            <SlidersHorizontal />
          </button>
          <button
            aria-label="Fullscreen"
            onClick={() =>
              document.fullscreenElement ? document.exitFullscreen() : player.current?.requestFullscreen()
            }
          >
            <Maximize />
          </button>
        </div>
      </div>
      {panel === 'info' && s && (
        <aside className="popup stats-panel">
          <div>
            <h3>Playback info</h3>
            <button onClick={() => open('')}>
              <X size={17} />
            </button>
          </div>
          <PlaybackFacts stream={s} buffer={browserBuffer} subtitle={m.subtitles[sub]} />
          {admin && (
            <a className="activity-link" href="#admin/activity" target="_blank" rel="noreferrer">
              Server activity
            </a>
          )}
        </aside>
      )}
      {panel === 'subs' && (
        <aside className="popup option-panel">
          <h3>Subtitles</h3>
          {button('Off', sub === -1, () => language(-1))}
          {m.subtitles.map((n, i) => button(subtitleLabel(n), sub === i, () => language(i), i))}
        </aside>
      )}
      {panel === 'quality' && (
        <aside className="popup option-panel">
          <h3>Playback quality</h3>
          {['Auto', ...options].map((q) => button(labels[q] || q, q === quality, () => start(q)))}
          {m.audio.length > 1 && (
            <>
              <h3>Audio</h3>
              {m.audio.map((t, i) =>
                button(i + 1 + ' · ' + audioLabel(t), i === audio, () => start(quality, i)),
              )}
            </>
          )}
        </aside>
      )}
    </div>
  )
}
