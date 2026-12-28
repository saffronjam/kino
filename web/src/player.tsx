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
import { type Media, type Stream, api, episode, message } from './api'
import { CaptionsLayer, type Cue } from './captions'
import { average, clock, Facts, formats } from './playback'
import { audioLabel, subtitleLabel } from './media-labels'
import { BusyIcon } from './busy-icon'
import type { Preferences } from './settings'

type Plan = { stream: Stream; url: string; offset: number; options: string[]; height: number; kbps: number }

// Only the range containing the playhead can be played without another wait.
export function bufferedAhead(ranges: TimeRanges, at: number) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= at && at < ranges.end(i)) return ranges.end(i) - at
  }
  return 0
}

const labels: Record<string, string> = {
  '2160p': '2160p · 25 Mbps',
  '1080p': '1080p · 10 Mbps',
  '720p': '720p · 4 Mbps',
  '480p': '480p · 1.5 Mbps',
}
const seconds = (s: string) => s.split(':').reduce((n, x) => n * 60 + Number(x), 0)
export function vtt(text: string): Cue[] {
  return text
    .replaceAll('\r', '')
    .split(/\n\n+/)
    .flatMap((block) => {
      const lines = block.split('\n'),
        i = lines.findIndex((l) => l.includes(' --> '))
      if (i < 0) return []
      const [a, b] = lines[i].split(' --> ')
      return [
        {
          start: seconds(a),
          end: seconds(b.split(' ')[0]),
          text: lines
            .slice(i + 1)
            .join('\n')
            .replace(/<[^>]+>/g, '')
            .replaceAll('&amp;', '&')
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>'),
        },
      ]
    })
    .sort((a, b) => a.start - b.start)
}
export async function capabilities(m: Media, video: HTMLVideoElement) {
  const codecs: Record<string, string> = {
    h264: 'avc1.640028',
    hevc: 'hvc1.1.6.L120.B0',
    hevc10: 'hvc1.2.4.L153.B0',
    av1: 'av01.0.08M.08',
    vp9: 'vp09.00.41.08',
    vp8: 'vp8',
  }
  const audio: Record<string, string> = {
    aac: 'mp4a.40.2',
    opus: 'opus',
    vorbis: 'vorbis',
    mp3: 'mp3',
    ac3: 'ac-3',
    eac3: 'ec-3',
  }
  const container = m.container === 'webm' ? 'webm' : 'mp4'
  const codec = codecs[m.video],
    ac = m.audio[0] && audio[m.audio[0].codec]
  const mime = 'video/' + container + '; codecs="' + codec + (ac ? ', ' + ac : '') + '"'
  let direct = Boolean(
    codec &&
    (!m.audio.length || ac) &&
    ['mp4', 'm4v', 'webm'].includes(m.container) &&
    video.canPlayType(mime),
  )
  const config = (
    height: number,
    width: number,
    contentType: string,
    bitrate: number,
  ): MediaDecodingConfiguration => ({
    type: 'file',
    video: { contentType, width, height, bitrate: bitrate || 5000000, framerate: 30 },
  })
  let maxHeight = 2160
  if (navigator.mediaCapabilities) {
    try {
      if (direct)
        direct = (
          await navigator.mediaCapabilities.decodingInfo(
            config(m.height, m.width, 'video/' + container + '; codecs="' + codec + '"', m.bitrate),
          )
        ).supported
      let supported = 0
      // Cropped H.264 (e.g. 1920×960) can be copied into HLS without scaling.
      // A preset one step down says nothing about support for the source.
      const source = m.video === 'h264' && !m.hdr
      const probes = [
        [2160, 3840, 25000000],
        [1080, 1920, 10000000],
        [720, 1280, 4000000],
        [480, 854, 1500000],
      ].filter(([h]) => (source ? h < m.height : h <= Math.max(480, m.height)))
      if (source) probes.unshift([m.height, m.width, m.bitrate])
      for (const [h, w, bitrate] of probes) {
        if (
          (
            await navigator.mediaCapabilities.decodingInfo(
              config(h, w, 'video/mp4; codecs="avc1.640028"', bitrate),
            )
          ).supported
        ) {
          supported = h
          break
        }
      }
      maxHeight = supported
    } catch {
      /* canPlayType provides the fallback */
    }
  }
  return {
    direct,
    hls: Hls.isSupported() || Boolean(video.canPlayType('application/vnd.apple.mpegurl')),
    maxHeight,
  }
}
export default function Player({
  m,
  prefs,
  restart,
  admin,
}: {
  m: Media
  prefs: Preferences
  restart: boolean
  admin: boolean
}) {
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
    location.hash = 'title/' + m.id
  }
  useEffect(() => {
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
        .catch(() => warn('Could not load subtitles'))
    return () => {
      alive = false
    }
  }, [sub, m.id])
  const update = (t: number) => {
    pos.current = t
    setTime(t)
  }
  const stop = (id: string) => api('heartbeat', { id, position: pos.current, stop: true }).catch(() => {})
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
            next = await api<Plan>('heartbeat', { id: p.stream.id, position: target })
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
      void el.play().catch(() => {
        if (!active()) return
        pause(true)
        retry(false)
        fail('')
        load(false)
      })
    }
    el.onloadedmetadata = ready
    if (!direct && Hls.isSupported()) {
      const hls = new Hls({
        startPosition: 0,
        liveSyncDurationCount: 25,
        liveMaxLatencyDurationCount: Infinity,
        maxBufferLength: 35,
        backBufferLength: 20,
      })
      engine.current = hls
      hls.loadSource(p.url)
      hls.attachMedia(el)
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal && active() && engine.current === hls) {
          retry(false)
          fail('Stream interrupted. Retry from your current position.')
          load(false)
        }
      })
    } else {
      el.src = p.url
      el.load()
    }
  }
  async function start(q: string, a = audio, skip = false, isRetry = false) {
    const version = ++generation.current
    const position = pos.current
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
        position,
        audio: a,
        ...caps,
        forceTranscode: fallback.current,
        previous: current.current?.stream.id,
      }
      if (version !== generation.current) return
      let p: Plan
      try {
        p = await api<Plan>('play', { ...body, quality: q })
      } catch (e) {
        if (q === 'Auto' || current.current) throw e
        p = await api<Plan>('play', { ...body, quality: 'Auto' })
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
    if (!fallback.current && current.current.stream.mode !== 'Transcode') {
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
    update(t)
    if (current.current?.stream.mode === 'Direct play' && offset.current !== null)
      video.current!.currentTime = t
    else void start(quality)
  }
  function toggle() {
    if (error || offset.current === null) return
    const el = video.current!
    if (el.paused) void el.play().catch(badMedia)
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
  useEffect(() => {
    begin()
    const end = () => {
      if (current.current) {
        void stop(current.current.stream.id)
        current.current = null
      }
    }
    const timer = setInterval(async () => {
      const p = current.current
      const version = generation.current
      if (!p || attached.current !== version) return
      try {
        const next = await api<Plan>('heartbeat', { id: p.stream.id, position: pos.current })
        if (current.current !== p || version !== generation.current) return
        if (next.stream.state === 'error') {
          retry(false)
          load(false)
          fail(next.stream.error || 'Worker unavailable')
          return
        }
        if (next.stream.job !== p.stream.job) {
          fail('')
          warn('Switched worker. Resuming playback…')
          attach(next)
        } else show(next)
      } catch (e) {
        if (current.current === p && version === generation.current) {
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
  }, [m.id])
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
        action()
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
          pause(false)
        }}
        onPause={() => pause(true)}
        onCanPlay={() => {
          if (offset.current !== null) load(false)
        }}
        onWaiting={() => load(true)}
        onTimeUpdate={(e) => {
          if (offset.current !== null && e.currentTarget.readyState >= 1)
            update(Math.min(m.duration, e.currentTarget.currentTime + offset.current))
        }}
        onEnded={() => {
          if (offset.current === null) return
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
          <button className="cc" aria-label="Subtitles" aria-pressed={sub >= 0} onClick={() => menu('subs')}>
            <ClosedCaption />
          </button>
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
          <p>{s.pipeline.decision}</p>
          <Facts
            rows={{
              Mode: s.mode,
              ...formats(s),
              'Browser buffer': browserBuffer.toFixed(1) + ' s',
              'Server buffer': s.worker ? s.buffer.toFixed(1) + ' s' : '',
              'Average delivery': s.bytes ? average(s, Date.now() / 1000) : 'Measuring…',
              Subtitles: m.subtitles[sub] ? subtitleLabel(m.subtitles[sub]) : 'Off',
            }}
          />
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
