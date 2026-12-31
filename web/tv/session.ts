import { playPrepared } from '../shared/preparation'
import type { PlaybackTrace } from '../shared/playback-trace'
import { message, type Media } from '../src/api'
import { PlaybackExpired, type Plan } from '../shared/playback'
import type { TVClient } from './client'
import type { Platform, Engine, VideoEvents } from './platforms/platform'

export type Request = { position: number; quality: string; audio: number; previous?: string }
type Callbacks = {
  position: (value: number) => void
  waiting: (loading: boolean) => void
  info: (plan: Plan, engine: string, quality: string, buffer?: number) => void
  error: (text: string) => void
  expire: (position: number) => void
  upNext: () => Media | undefined
  end: (next?: Media, selectedAt?: number) => void
  handoff: () => void
}

// One lifetime per title, seek or track change. Each callback belongs to one
// engine so late native events cannot restart a player that has been closed.
export function begin(
  client: TVClient,
  platform: Platform,
  media: Media,
  host: HTMLElement,
  request: Request,
  trace: PlaybackTrace,
  notify: Callbacks,
) {
  let engine: Engine | undefined, plan: Plan | undefined
  let closed = false,
    ready = false,
    paused = false,
    working = false
  let { position, quality } = request
  let settlingUntil = 0,
    attempt = 0,
    ticker = 0,
    heartbeat = 0
  const stop = (id: string) =>
    client.api('heartbeat', { id, position, stop: true, ...trace.take() }).catch(() => {})
  function stopSession() {
    if (closed) return
    closed = true
    ++attempt
    clearInterval(ticker)
    clearInterval(heartbeat)
    if (plan) void stop(plan.stream.id)
  }
  function close() {
    stopSession()
    engine?.close()
    engine = undefined
  }
  function complete(selectedAt?: number) {
    if (closed) return
    position = media.duration
    const next = notify.upNext()
    trace.finish(position, next, selectedAt)
    // Keep the last frame mounted until the episode transition finishes.
    stopSession()
    notify.end(next, selectedAt)
  }
  function fail(e: unknown, reported = false) {
    if (closed) return
    if (e instanceof PlaybackExpired) {
      plan = undefined
      close()
      notify.expire(position)
      return
    }
    if (!reported) trace.event('player_error', position)
    close()
    notify.error(message(e))
  }
  function pause(value: boolean) {
    if (closed) return
    if (paused === value) return
    trace.event(value ? 'pause' : 'resume', position)
    paused = value
    if (ready) {
      try {
        if (value) {
          engine?.pause()
          notify.waiting(false)
          void beat().catch(fail)
        } else engine?.play()
      } catch {
        fail(Error('Cannot resume playback. Try again.'))
      }
    }
  }
  function update() {
    if (closed || !ready || !engine || !plan) return
    const elapsed = engine.position()
    if (!Number.isFinite(elapsed) || elapsed < 0) return
    const next = Math.min(media.duration, plan.offset + elapsed)
    // A freshly opened decoder can report zero or its previous time even
    // after seek completion. Don't publish that to the UI or heartbeat.
    // Eventually trust the decoder if it really landed on another keyframe.
    if (performance.now() < settlingUntil && Math.abs(next - position) > 1) return
    settlingUntil = 0
    position = next
    if (!paused) trace.advanced(position)
    notify.position(position)
  }
  async function beat() {
    if (closed || !plan || working) return
    working = true
    const batch = trace.take(engine?.buffered())
    try {
      const next = await client
        .api<Plan>('heartbeat', { id: plan.stream.id, position, paused, ...batch })
        .catch((error) => {
          if (!closed) {
            trace.retry(batch.events)
            trace.event('heartbeat_error', position)
          }
          throw error
        })
      if (closed) return
      if (next.handedOff) {
        close()
        notify.handoff()
        return
      }
      if (next.stream.state === 'error') throw Error(next.stream.error || 'Playback stopped.')
      if (next.stream.job !== plan.stream.job) {
        await attach({ ...next, options: plan.options })
      } else {
        plan = { ...next, options: plan.options }
        if (engine) notify.info(plan, engine.name, quality, engine.buffered())
      }
    } finally {
      working = false
    }
  }
  async function attach(next: Plan) {
    const version = ++attempt
    const active = () => !closed && version === attempt
    ready = false
    engine?.close()
    plan = next
    notify.waiting(true)
    const adaptive = plan.stream.mode !== 'Direct play'
    const deadline = Date.now() + 25000
    // Copy jobs start on a keyframe. The worker reports its actual offset
    // after reading the source, which can be earlier than the requested time.
    while (adaptive && position > 0 && plan.stream.pipeline.copy_video && plan.stream.state === 'starting') {
      if (Date.now() > deadline) throw Error('The worker took too long to start.')
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (!active()) return
      const result: Plan = await client.api('heartbeat', { id: plan.stream.id, position, ...trace.take() })
      if (!active()) return
      if (result.stream.state === 'error') throw Error(result.stream.error || 'Cannot open this stream.')
      plan = { ...result, options: next.options }
    }
    for (const create of platform.players(media, adaptive, position)) {
      let replaced = false,
        reported = false
      const events: VideoEvents = {
        diagnostic: (kind, value) => {
          if (!active() || replaced) return
          if (typeof value === 'object' && value.fatal) reported = true
          trace.event(kind, position, value)
        },
        waiting: (loading) => {
          if (active() && !replaced) trace.event(loading ? 'waiting' : 'buffered', position)
          if (active() && !replaced && !(ready && paused && loading)) notify.waiting(loading)
        },
        end: () => {
          if (active() && !replaced) complete()
        },
        error: () => {
          if (active() && !replaced) fail(Error('Video playback stopped. Try again.'), reported)
        },
      }
      let timeout = 0
      try {
        engine = create(host, events)
        trace.event(engine.name === 'AVPlay' ? 'avplay' : 'html', position)
        notify.info(plan, engine.name, quality)
        await Promise.race([
          engine.open(
            client.origin + plan.url,
            adaptive,
            Math.max(0, position - plan.offset),
            media.duration - position,
          ),
          new Promise<never>((_, reject) => {
            timeout = window.setTimeout(() => reject(Error('Timed out opening the video.')), 20000)
          }),
        ])
        if (!active()) return
        settlingUntil = performance.now() + 2000
        ready = true
        trace.event('playing', position)
        if (paused) engine.pause()
        notify.info(plan, engine.name, quality, engine.buffered())
        notify.waiting(false)
        return
      } catch {
        if (!active()) return
        if (!reported) trace.event('open_error', position, { fatal: true })
        replaced = true
        engine?.close()
        engine = undefined
      } finally {
        clearTimeout(timeout)
      }
    }
    if (!adaptive) {
      quality = 'Auto'
      trace.event('fallback', position)
      return open(false)
    }
    fail(Error('This TV could not play the stream.'), true)
  }
  async function open(allowDirect: boolean): Promise<void> {
    const caps = await platform.capabilities(media)
    if (closed) return
    const body = {
      ...caps,
      media: media.id,
      resume: position > 0,
      position,
      audio: request.audio,
      direct: allowDirect && caps.direct,
      previous: plan?.stream.id ?? request.previous,
    }
    let next: Plan
    try {
      next = await playPrepared(media.id, (ticket) =>
        client.api('play', { ...body, ticket, quality, ...trace.take() }),
      )
    } catch (e) {
      if (closed || quality === 'Auto') throw e
      trace.event('fallback', position)
      quality = 'Auto'
      next = await client.api('play', { ...body, quality, ...trace.take() })
    }
    if (closed) {
      void stop(next.stream.id)
      return
    }
    await attach(next)
  }
  open(true)
    .then(() => {
      if (closed) return
      ticker = window.setInterval(() => {
        try {
          update()
        } catch (e) {
          fail(e)
        }
      }, 200)
      heartbeat = window.setInterval(() => beat().catch(fail), 3000)
    })
    .catch(fail)
  return { close, pause, complete }
}
