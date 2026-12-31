import { hlsFailure, mediaFailure } from '../../shared/player-errors'
import type Hls from 'hls.js'
import { bufferedAhead } from '../../shared/playback'
import { capabilities } from '../../shared/capabilities'
import { keyboard, lifecycle, type Engine, type Platform, type VideoEvents } from './platform'

// Samsung normally uses AVPlay. Parse the bundled HLS fallback only if
// the HTML engine actually needs it, or the browser preview probes it.
let library: Promise<typeof Hls> | undefined
function loadHls() {
  return (library ??= new Promise<typeof Hls>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'hls.min.js'
    const failed = () => {
      library = undefined
      reject(Error('Could not load the HLS player'))
    }
    script.onload = () => {
      const player = (window as Window & { Hls?: typeof Hls }).Hls
      if (player) resolve(player)
      else failed()
    }
    script.onerror = failed
    document.head.append(script)
  }))
}

export function htmlPlayer(host: HTMLElement, events: VideoEvents): Engine {
  const el = document.createElement('video')
  el.playsInline = true
  host.append(el)
  let closed = false
  let hls: Hls | undefined
  let rejectPending: ((reason: Error) => void) | undefined
  function fail() {
    if (closed) return
    if (rejectPending) rejectPending(Error('Could not open video'))
    else events.error()
  }
  el.onstalled = () => events.diagnostic?.('stalled')
  el.onseeked = () => events.diagnostic?.('seeked')
  function mediaError(rejection?: unknown) {
    if (closed) return
    events.diagnostic?.('player_error', mediaFailure(el.error, rejection))
    fail()
  }
  el.onerror = () => mediaError()
  el.onended = events.end
  el.onwaiting = () => {
    if (!el.paused) events.waiting(true)
  }
  el.onplaying = () => events.waiting(false)
  return {
    name: 'HTML video',
    async open(url, adaptive, start, remaining) {
      const Hls = adaptive ? await loadHls() : undefined
      if (closed) return
      const metadata = new Promise<void>((resolve, reject) => {
        rejectPending = reject
        el.onloadedmetadata = () => resolve()
      })
      if (Hls?.isSupported()) {
        hls = new Hls({
          startPosition: 0,
          liveSyncDurationCount: 25,
          backBufferLength: 20,
          maxBufferLength: 35,
        })
        hls.on(Hls.Events.ERROR, (_, data) => {
          if (!closed) events.diagnostic?.('hls_error', hlsFailure(data))
          if (data.fatal) fail()
        })
        hls.loadSource(url)
        hls.attachMedia(el)
      } else el.src = url
      await metadata
      rejectPending = undefined
      if (closed) return
      if (start > 0) el.currentTime = start
      if (adaptive && start > 0) {
        const deadline = performance.now() + 6000
        while (
          !closed &&
          !el.error &&
          performance.now() < deadline &&
          bufferedAhead(el.buffered, start) < Math.min(2, remaining - 0.2)
        )
          await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (!closed)
        await el.play().catch((e) => {
          if (!closed && !el.error) events.diagnostic?.('player_error', mediaFailure(null, e))
          throw e
        })
    },
    position: () => el.currentTime,
    buffered: () => bufferedAhead(el.buffered, el.currentTime),
    play: () => {
      void el.play().catch(mediaError)
    },
    pause: () => el.pause(),
    close() {
      closed = true
      rejectPending?.(Error('Closed'))
      el.onstalled = el.onseeked = null
      el.onplaying = el.onended = el.onwaiting = el.onerror = el.onloadedmetadata = null
      hls?.destroy()
      el.pause()
      el.removeAttribute('src')
      el.load()
      el.remove()
    },
  }
}
export const browser: Platform = {
  name: 'TV preview',
  storage: localStorage,
  subscribe: keyboard,
  lifecycle,
  leave: () => window.close(),
  capabilities: async (m) =>
    capabilities(m, document.createElement('video'), (await loadHls()).isSupported()),
  players: () => [htmlPlayer],
}
