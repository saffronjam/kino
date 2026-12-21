import { useState, useEffect, useRef, useMemo } from 'react'
import {
  ArrowLeft,
  Activity,
  Captions,
  Check,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Settings2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { Title } from './catalog'
import { art, clock, quality } from './catalog'
import type { Viewer } from './main'

import { CaptionsLayer } from './captions'
import { qualities as options, stored, eligibleEncoders, encoderNames, readConfig } from './settings'
import type { Machine } from './samples'
import { isBlocking, PlaybackState } from './playback-state'
import { SimulatorButton, useSimulation } from './simulation'

type Props = {
  machine: Machine
  title: Title
  viewer: Viewer
  back: () => void
  save: (id: string, n: number) => void
}
type Panel = 'stats' | 'subs' | 'quality' | ''

export function Player({ title: t, viewer, back, save, machine }: Props) {
  const end = t.minutes * 60
  const [seconds, setSeconds] = useState(viewer.progress[t.id] || 0)
  const [playing, play] = useState(true)
  const [volume, setVolume] = useState(75)
  const [muted, mute] = useState(false)
  const [full, fullscreen] = useState(false)
  const [panel, setPanel] = useState<Panel>('')
  const [hover, preview] = useState<number>()
  const [subtitles, subtitle] = useState(viewer.subtitles)
  const [qualityLevel, selectQuality] = useState(Math.max(0, options.indexOf(viewer.quality)))
  const { scene, reset } = useSimulation()
  const config = useMemo(() => readConfig(machine.name), [machine.name])
  const [disabled] = useState(() => stored<string[]>('disabled', []))
  const encoders = eligibleEncoders(machine, config, disabled)
  const [failedEncoder, fail] = useState('')
  const [incompatible, unsupported] = useState(false)
  const fallback = scene === 'fallback'
  const encoder = fallback ? encoders[1] : encoders.find((id) => id !== failedEncoder)
  const level = fallback ? (encoder ? qualityLevel || 1 : 0) : qualityLevel
  const engine = encoder ? encoderNames[encoder] : ''
  const state = scene || (level && !encoder ? 'blocked' : incompatible && !level ? 'unsupported' : '')
  const blocking = isBlocking(state)
  const captions = scene === 'captions' ? 'Off' : subtitles
  // Opening a demo from another page must never add a title to Continue watching.
  const previewOnly = useRef(!!scene)
  const current = useRef(seconds)
  const normalTime = useRef(seconds)
  const simulating = useRef(!!scene)
  useEffect(() => {
    if (scene) {
      setPanel('')
      unsupported(false)
    }
    if (simulating.current && !scene) {
      current.current = normalTime.current
      setSeconds(normalTime.current)
    }
    simulating.current = !!scene
  }, [scene])
  function recover(action: 'retry' | 'original' | 'quality' | 'subs' | 'dismiss') {
    if (action === 'original') {
      selectQuality(0)
      unsupported(false)
    }
    if (action === 'quality' || action === 'subs') setPanel(action)
    if (state === 'unsupported') unsupported(true)
    if (state === 'captions') subtitle('Off')
    if (fallback && action === 'dismiss') {
      fail(encoders[0] ?? '')
      selectQuality(level)
    }
    if (action === 'retry') {
      fail('')
      if (fallback && encoders.length) selectQuality(qualityLevel || 1)
    }
    reset()
  }
  const [hint, showHint] = useState('')
  const label = level ? 'Transcoding' : 'Direct play'
  const volumeLevel = muted ? 0 : volume
  const player = useRef<HTMLDivElement>(null)
  const hintTimer = useRef<number>(0)
  const limit = (v: number) => Math.max(0, Math.min(end, v))
  const seek = (v: number) => {
    const value = limit(v)
    if (!scene) normalTime.current = value
    current.current = value
    setSeconds(value)
    if (value === end) play(false)
  }
  const toggle = () => {
    if (seconds === end) seek(0)
    play(!playing)
  }
  function frame(time: number) {
    const pct = time / end
    if (t.id === 'dune') return '/art/dune-' + Math.min(11, Math.floor(pct * 12)) + '.jpg'
    return art(t, pct < 0.38 ? 'scene' : pct < 0.72 ? 'still' : 'wide')
  }
  function jump(amount: number) {
    seek(seconds + amount)
    showHint((amount > 0 ? '+' : '') + amount + 's')
    clearTimeout(hintTimer.current)
    hintTimer.current = window.setTimeout(() => showHint(''), 650)
  }
  function openPanel(id: Panel) {
    setPanel(panel === id ? '' : id)
  }
  async function expand() {
    if (!document.fullscreenEnabled) {
      fullscreen((v) => !v)
      return
    }
    if (document.fullscreenElement) await document.exitFullscreen()
    else await player.current?.requestFullscreen()
  }
  useEffect(() => {
    if (!playing || blocking) return
    const timer = setInterval(() => seek(current.current + 1), 1000)
    return () => clearInterval(timer)
  }, [playing, blocking, scene])
  useEffect(() => {
    const persist = () => {
      if (!previewOnly.current && !simulating.current && normalTime.current !== viewer.progress[t.id])
        save(t.id, normalTime.current === end ? 0 : normalTime.current)
    }
    const sync = () => fullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', sync)
    const interval = window.setInterval(persist, 5000)
    window.addEventListener('pagehide', persist)
    return () => {
      clearInterval(interval)
      clearTimeout(hintTimer.current)
      window.removeEventListener('pagehide', persist)
      document.removeEventListener('fullscreenchange', sync)
      persist()
    }
  }, [])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector('.sim-drawer[open]')) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        panel ? setPanel('') : full ? void expand() : back()
        return
      }
      if (blocking && e.key.toLowerCase() !== 'f') return
      if (e.target instanceof HTMLInputElement && e.key.startsWith('Arrow')) return
      if (e.target instanceof HTMLButtonElement && e.key === ' ') return
      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          toggle()
          break
        case 'arrowright':
          jump(10)
          break
        case 'arrowleft':
          jump(-10)
          break
        case 'f':
          void expand()
          break
        case 'm':
          mute(!muted)
          break
        case 'c':
          subtitle(subtitles === 'Off' ? 'English' : 'Off')
          break
        case 'i':
          openPanel('stats')
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const value = (n: number) => ({
    background: 'linear-gradient(to right, var(--accent) ' + n + '%, #ffffff59 ' + n + '%)',
  })
  const picture = level ? options[level] : quality(t) + ' · ' + (t.hd ? 'H.264' : 'HEVC')
  return (
    <div className={'player' + (full ? ' fullscreen' : '')} ref={player} aria-label="Player preview">
      {scene !== 'startup' && <img className="frame" src={frame(seconds)} alt="" />}
      <div className="screen" onClick={() => (panel ? setPanel('') : toggle())} aria-hidden="true" />
      <div className="play-header">
        <button onClick={back} className="icon-btn" aria-label="Exit player">
          <ArrowLeft />
        </button>
        <div className="now-title">
          <strong>{t.name}</strong>
          <small>{t.episode || t.year + ' · ' + t.genres}</small>
        </div>
        <SimulatorButton />
      </div>
      <PlaybackState
        incompatible={incompatible}
        state={state}
        back={back}
        recover={recover}
        fallback={
          encoder
            ? 'The first encoder failed. Playback is continuing with ' + engine + '.'
            : 'No other enabled encoder can handle this stream. Playing the original instead.'
        }
      />
      {!blocking && !playing && !panel && (
        <button className="mid-play" onClick={toggle} aria-label="Continue playback">
          <Play size={35} fill="currentColor" />
        </button>
      )}
      {!blocking && hint && <span className="seek-hint">{hint}</span>}
      {!blocking && !panel && <CaptionsLayer prefs={viewer} language={captions} time={seconds} />}
      <div className="transport" inert={blocking}>
        <div className="timeline">
          {hover !== undefined && (
            <div
              className="thumbnail"
              style={{ left: 'clamp(72px,' + (hover / end) * 100 + '%,100% - 72px)' }}
            >
              {config.thumbnails && <img alt="" src={frame(hover)} />}
              <span>{clock(hover)}</span>
            </div>
          )}
          <input
            type="range"
            min="0"
            max={end}
            value={seconds}
            aria-label="Seek"
            aria-valuetext={clock(seconds)}
            onChange={(e) => seek(+e.target.value)}
            style={value((seconds / end) * 100)}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              preview(limit(((e.clientX - r.left) / r.width) * end))
            }}
            onPointerLeave={() => preview(undefined)}
          />
        </div>
        <div className="controls">
          <button aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
          <button className="jump" aria-label="Back 10 seconds" onClick={() => jump(-10)}>
            <RotateCcw />
            <span>10</span>
          </button>
          <button className="jump" aria-label="Forward 10 seconds" onClick={() => jump(10)}>
            <RotateCw />
            <span>10</span>
          </button>
          <button
            aria-label={volumeLevel ? 'Mute' : 'Unmute'}
            onClick={() => {
              if (!volume) setVolume(75)
              mute(!!volumeLevel)
            }}
          >
            {volumeLevel ? <Volume2 /> : <VolumeX />}
          </button>
          <input
            className="volume"
            aria-label="Volume"
            type="range"
            value={volumeLevel}
            onChange={(e) => {
              setVolume(+e.target.value)
              mute(false)
            }}
            style={value(volumeLevel)}
          />
          <span className="timecode">
            {clock(seconds)} <span>/ {clock(end)}</span>
          </span>
          <button
            className="playback-info"
            aria-label="Playback info"
            title="Playback info (I)"
            aria-keyshortcuts="I"
            aria-expanded={panel === 'stats'}
            onClick={() => openPanel('stats')}
          >
            <Activity />
          </button>
          <button
            className="cc"
            aria-label="Subtitles"
            aria-pressed={captions !== 'Off'}
            onClick={() => openPanel('subs')}
          >
            <Captions />
          </button>
          <button aria-label="Playback quality" onClick={() => openPanel('quality')}>
            <Settings2 />
          </button>
          <button aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={expand}>
            {full ? <Minimize /> : <Maximize />}
          </button>
        </div>
      </div>
      {!blocking && panel === 'stats' && (
        <aside className="popup stats-panel">
          <div>
            <h3>Playback info</h3>
            <button aria-label="Close playback info" onClick={() => setPanel('')}>
              <X size={18} />
            </button>
          </div>
          <p>
            {level
              ? 'Your quality limit requires a lower bitrate. ' + engine + ' is encoding the video.'
              : 'This browser supports the source video, audio and container.'}
          </p>
          <dl>
            <div>
              <dt>Mode</dt>
              <dd>{label}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>
                {quality(t)} · {t.hd ? 'H.264' : 'HEVC'}
              </dd>
            </div>
            <div>
              <dt>Output</dt>
              <dd>{picture}</dd>
            </div>
            <div>
              <dt>Encoder</dt>
              <dd>{level ? encoder + ' · H.264' : 'None'}</dd>
            </div>
            <div>
              <dt>Network</dt>
              <dd>{level === 2 ? '3.8' : level ? '9.6' : t.hd ? '14.8' : '62.4'} Mbps</dd>
            </div>
            <div>
              <dt>Subtitles</dt>
              <dd>{captions}</dd>
            </div>
          </dl>
          <small>Simulated stream · Preview stills</small>
        </aside>
      )}
      {(panel === 'subs' || panel === 'quality') && (
        <aside className="popup option-panel">
          <h3>{panel === 'subs' ? 'Subtitles' : 'Playback quality'}</h3>
          {(panel === 'subs' ? ['Off', 'English', 'Swedish'] : options).map((label, i) => (
            <button
              key={label}
              disabled={panel === 'quality' && incompatible && i === 0}
              onClick={() => {
                if (panel === 'subs') subtitle(label)
                else {
                  selectQuality(i)
                  fail('')
                }
                if (scene) reset()
                setPanel('')
              }}
            >
              {label}
              {(panel === 'subs' ? captions === label : level === i) && <Check size={17} />}
            </button>
          ))}
        </aside>
      )}
    </div>
  )
}
