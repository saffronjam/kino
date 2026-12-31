import { Metadata } from '../shared/metadata'
import { CenterPlay, PlaybackSession } from '../shared/playback-session'
import { ArtworkImage } from './artwork'
import { playPrepared } from '../shared/preparation'
import { hlsFailure, mediaFailure } from '../shared/player-errors'
import { PlaybackTrace } from '../shared/playback-trace'
import { useEffect, useRef, useState, useEffectEvent } from 'react'
import {
  Activity,
  ArrowLeft,
  Check,
  ClosedCaption,
  LoaderCircle,
  LockKeyhole,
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
import { EpisodePrompt, useEpisodeHandoff, useEpisodeTransition } from '../shared/up-next'
import { StreamOptions } from '../shared/stream-options'
import { subtitleLabel } from './media-labels'
import { BusyIcon } from './busy-icon'
import type { Preferences } from './settings'

import { PlaybackExpired, type Plan, vtt, bufferedAhead } from '../shared/playback'
import { capabilities as probe } from '../shared/capabilities'
export const capabilities = (m: Media, video: HTMLVideoElement) => probe(m, video, Hls.isSupported())
export { bufferedAhead, vtt } from '../shared/playback'
type PlayerProps = {
  m: Media
  prefs: Preferences
  restart: boolean
  admin: boolean
  next?: Media
  back: () => void
  finish: (next?: Media) => void
}

// Fullscreen and volume belong to the viewing, but every episode gets a
// fresh video element, trace, stream and set of event listeners.
export default function Player(props: PlayerProps) {
  const host = useRef<HTMLDivElement>(null)
  const [volume, sound] = useState(1)
  const handoff = useEpisodeHandoff(props.m.id, props.finish)
  return (
    <div ref={host}>
      <PlaybackSession
        key={props.m.id}
        start={props.restart ? 0 : props.m.position}
        artwork={<ArtworkImage imageKey={props.m.cover} />}
        back={props.back}
      >
        {(startPosition, expire) => (
          <Stream
            {...props}
            {...handoff}
            startPosition={startPosition}
            expire={expire}
            volume={volume}
            sound={sound}
            fullscreen={() =>
              document.fullscreenElement ? document.exitFullscreen() : host.current?.requestFullscreen()
            }
          />
        )}
      </PlaybackSession>
    </div>
  )
}

function Stream({
  m,
  prefs,
  startPosition,
  startHidden,
  advanceTo,
  expire,
  admin,
  next,
  back,
  finish,
  volume,
  sound,
  fullscreen,
}: PlayerProps &
  ReturnType<typeof useEpisodeHandoff> & {
    startPosition: number
    expire: (position: number) => void
    volume: number
    sound: (volume: number) => void
    fullscreen: () => void
  }) {
  const [autoplay, setAutoplay] = useState(true)
  const [trace] = useState(() => new PlaybackTrace())
  const screenAction = useRef<'playback' | 'show' | 'hide'>('playback')
  const pauseRequested = useRef(false),
    video = useRef<HTMLVideoElement>(null),
    engine = useRef<Hls | null>(null),
    current = useRef<Plan | null>(null)
  const pos = useRef(startPosition),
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
    [paused, setPaused] = useState(false),
    [panel, open] = useState<'' | 'info' | 'subs' | 'quality'>(''),
    [locked, lock] = useState(false),
    [overlay, setOverlay] = useState<'visible' | 'idle' | 'hidden'>(startHidden ? 'idle' : 'visible')
  const quiet = !panel && !error && (overlay === 'hidden' || (overlay === 'idle' && !paused))
  const transition = useEpisodeTransition(loading)
  const popup = panel || (locked ? 'info' : '')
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
  function pause(value: boolean) {
    pauseRequested.current = value
    setPaused(value)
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
  function expired(e: unknown) {
    if (!(e instanceof PlaybackExpired)) return false
    current.current = null
    offset.current = null
    expire(pos.current)
    return true
  }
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
          if (active() && !expired(e)) {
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
      if (pauseRequested.current) {
        retry(false)
        fail('')
        load(false)
      } else play(el)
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
        resume: startPosition > 0,
        position,
        audio: a,
        ...caps,
        forceTranscode: fallback.current,
        previous: current.current?.stream.id,
      }
      if (version !== generation.current) return
      let p: Plan
      try {
        p = await playPrepared(m.id, (ticket) =>
          api('play', { ...body, ticket, quality: q, ...trace.take() }),
        )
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
  function seek(to: number, kind: 'seek' | 'skip_intro' = 'seek') {
    const t = Math.max(0, Math.min(to, m.duration - 0.1))
    trace.event(kind, pos.current, t)
    update(t)
    if (current.current?.stream.mode === 'Direct play' && offset.current !== null)
      video.current!.currentTime = t
    else void start(quality)
  }
  function play(el: HTMLVideoElement) {
    const version = generation.current
    void el.play().catch((error) => {
      if (version !== generation.current || el.error || error?.name === 'AbortError') return
      trace.event('player_error', pos.current, mediaFailure(null, error))
      pause(true)
      retry(false)
      fail('')
      load(false)
    })
  }
  function toggle() {
    if (error) return
    // Preparing a stream can leave the element paused until the first
    // playable segment arrives. Keep the viewer's intent across that wait.
    pause(!pauseRequested.current)
    if (offset.current === null) return
    const el = video.current!
    if (pauseRequested.current) el.pause()
    else play(el)
  }
  function complete(selectedAt?: number) {
    if (offset.current === null || !current.current) return
    offset.current = null
    trace.finish(m.duration, autoplay ? next : undefined, selectedAt)
    pos.current = m.duration
    video.current?.pause()
    void stop(current.current.stream.id)
    current.current = null
    if (autoplay && next) transition.advance(() => advanceTo(next, selectedAt))
    else finish()
  }
  function wake() {
    setOverlay('visible')
    clearTimeout(idle.current)
    idle.current = window.setTimeout(() => setOverlay('idle'), 3200)
  }
  const begin = useEffectEvent(() => {
    video.current!.volume = volume
    void start(quality)
    if (!startHidden) wake()
  })
  useEffect(() => {
    if (popup !== 'info') return
    const sample = () => {
      const el = video.current
      setBrowserBuffer(el && offset.current !== null ? bufferedAhead(el.buffered, el.currentTime) : 0)
    }
    sample()
    const timer = window.setInterval(sample, 250)
    return () => clearInterval(timer)
  }, [popup])
  const dispose = useEffectEvent(() => {
    ++generation.current
    engine.current?.destroy()
    clearTimeout(idle.current)
  })
  const onExpiry = useEffectEvent(expired)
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
          paused: pauseRequested.current,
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
        if (current.current === p && version === generation.current && !onExpiry(e)) {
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
      if (transition.leaving.current) return
      wake()
      if (e.key === 'Escape') {
        if (panel) open('')
        else if (locked) lock(false)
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
  function menu(name: 'subs' | 'quality') {
    open(panel === name ? '' : name)
  }
  function cycleInfo() {
    if (!locked && panel !== 'info') open('info')
    else {
      lock(!locked)
      open('')
    }
    wake()
  }
  const progress = m.duration > 0 ? Math.min(1, (drag ?? time) / m.duration) : 0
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
    <div className={'player' + (quiet ? ' quiet' : '')} onPointerMove={wake} onPointerDown={wake}>
      <video
        ref={video}
        className="frame"
        playsInline
        onPlaying={() => {
          if (offset.current === null || video.current?.paused) return
          fail('')
          retry(false)
          load(false)
          trace.event('playing', pos.current)
          pause(false)
        }}
        onPause={() => {
          if (offset.current !== null && current.current && video.current?.paused && !video.current.ended) {
            pause(true)
            trace.event('pause', pos.current)
            const batch = trace.take()
            const plan = current.current
            const version = generation.current
            void api('heartbeat', {
              id: plan.stream.id,
              position: pos.current,
              paused: true,
              ...batch,
            }).catch((e) => {
              if (current.current === plan && version === generation.current && !expired(e))
                trace.retry(batch.events)
            })
          }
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
        onEnded={() => complete()}
        onError={badMedia}
      />
      {transition.shade}
      <div
        className={'screen' + (error ? ' interrupted' : '')}
        onPointerDown={(e) => {
          // Capture the tap's intent before pointer-down bubbles and wakes the controls.
          if (e.isPrimary)
            screenAction.current = e.pointerType === 'touch' ? (quiet ? 'show' : 'hide') : 'playback'
        }}
        onClick={() => {
          if (panel) open('')
          else if (screenAction.current === 'playback') toggle()
          else if (screenAction.current === 'hide') {
            clearTimeout(idle.current)
            setOverlay('hidden')
          }
        }}
      />
      <CaptionsLayer prefs={prefs} language={m.subtitles[sub] || 'Off'} cues={cues} time={time} />
      <div className="play-header">
        <button className="icon-btn" aria-label="Exit player" onClick={back}>
          <ArrowLeft />
        </button>
        <div className="now-title">
          <strong>{m.title}</strong>
          <small>
            <Metadata parts={[episode(m), m.episode_title]} />
          </small>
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
      ) : loading && !paused ? (
        <div className="seek-hint" role="status" aria-label="Buffering">
          <LoaderCircle className="spin" size={36} />
        </div>
      ) : null}
      <CenterPlay hidden={!paused || quiet || !!error} play={toggle} label="Continue playback" />
      {warning && (
        <button className="toast" onClick={() => warn('')}>
          {warning}
          <X size={15} />
        </button>
      )}
      {!error && !loading && !panel && drag === undefined && (
        <EpisodePrompt
          next={autoplay ? next : undefined}
          segments={s?.segments}
          duration={m.duration}
          position={time}
          controls={!quiet}
          skip={(to) => seek(to, 'skip_intro')}
          play={() => complete(pos.current)}
          cancel={() => setAutoplay(false)}
        />
      )}
      <div className="transport" hidden={!!error}>
        <div className="timeline">
          {hover !== undefined && <SeekPreview media={m} time={hover} />}
          <div className="seek-track" aria-hidden="true" data-dragging={drag !== undefined}>
            <span className="seek-fill" style={{ transform: `scaleX(${progress})` }} />
            <span className="seek-head" style={{ transform: `translateX(${100 * progress}%)` }} />
          </div>
          <input
            aria-label="Seek"
            type="range"
            min={0}
            step={0.1}
            max={m.duration}
            value={drag ?? time}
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
            aria-expanded={popup === 'info'}
            aria-description={locked ? 'Locked' : undefined}
            onClick={cycleInfo}
          >
            <Activity />
            {locked && <LockKeyhole className="info-lock" />}
          </button>
          {m.subtitles.length > 0 && (
            <button
              className="cc"
              aria-label="Subtitles"
              aria-expanded={panel === 'subs'}
              aria-pressed={sub >= 0}
              onClick={() => menu('subs')}
            >
              <ClosedCaption />
            </button>
          )}
          <button
            aria-label="Playback quality"
            aria-expanded={panel === 'quality'}
            onClick={() => menu('quality')}
          >
            <SlidersHorizontal />
          </button>
          <button aria-label="Fullscreen" onClick={fullscreen}>
            <Maximize />
          </button>
        </div>
      </div>
      {s && (
        <aside
          className="popup stats-panel"
          inert={popup !== 'info'}
          data-dim={locked && !paused && !loading && !error}
        >
          <div>
            <h3>Playback info{locked && <LockKeyhole size={16} aria-label="Locked" />}</h3>
            <button
              aria-label="Close playback info"
              onClick={() => {
                lock(false)
                open('')
              }}
            >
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
      {m.subtitles.length > 0 && (
        <aside className="popup option-panel" inert={panel !== 'subs'}>
          <h3>Subtitles</h3>
          {button('Off', sub === -1, () => language(-1))}
          {m.subtitles.map((n, i) => button(subtitleLabel(n), sub === i, () => language(i), i))}
        </aside>
      )}
      <aside className="popup option-panel stream-options" inert={panel !== 'quality'}>
        <StreamOptions
          heading="h3"
          options={options}
          quality={quality}
          tracks={m.audio}
          audio={audio}
          change={(choice) => ('quality' in choice ? start(choice.quality) : start(quality, choice.audio))}
          close={() => open('')}
        />
      </aside>
    </div>
  )
}

function SeekPreview({ media, time }: { media: Media; time: number }) {
  const frame = Math.floor(time / 10)
  const sheet = Math.floor(frame / 100) + 1
  const [loaded, setLoaded] = useState<number>()
  const inset = loaded === sheet ? 72 : 40
  return (
    <div
      className="thumbnail"
      style={{ left: `clamp(${inset}px, ${(100 * time) / media.duration}%, 100% - ${inset}px)` }}
    >
      {sheet <= media.sheets && (
        <div className="seek-frame" hidden={loaded !== sheet}>
          <img
            key={sheet}
            src={`/api/assets/${media.id}/sheet${sheet}.jpg`}
            alt=""
            onLoad={() => setLoaded(sheet)}
            onError={() => setLoaded(undefined)}
            style={{
              transform: `translate(${-(frame % 10) * 10}%, ${-Math.floor((frame % 100) / 10) * 10}%)`,
            }}
          />
        </div>
      )}
      <span>{clock(time)}</span>
    </div>
  )
}
