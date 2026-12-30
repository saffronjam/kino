import { message, type Media } from '../src/api'
import type { Plan } from '../shared/playback'
import type { TVClient } from './client'
import type { Platform, Engine, VideoEvents } from './platforms/platform'

export type Request = { position: number; quality: string; audio: number; previous?: string }
type Callbacks = {
  position: (value: number) => void
  waiting: (loading: boolean) => void
  info: (plan: Plan, engine: string, quality: string, buffer?: number) => void
  error: (text: string) => void
  end: () => void
}

// One lifetime per title, seek or track change. Each callback belongs to one
// engine so late native events cannot restart a player that has been closed.
export function begin(
  client: TVClient,
  platform: Platform,
  media: Media,
  host: HTMLElement,
  request: Request,
  notify: Callbacks,
) {
  let engine: Engine | undefined, plan: Plan | undefined
  let closed = false,
    ready = false,
    paused = false,
    working = false
  let { position, quality } = request
  let attempt = 0,
    ticker = 0,
    heartbeat = 0
  const stop = (id: string) => client.api('heartbeat', { id, position, stop: true }).catch(() => {})
  function close() {
    if (closed) return
    closed = true
    ++attempt
    clearInterval(ticker)
    clearInterval(heartbeat)
    engine?.close()
    if (plan) void stop(plan.stream.id)
  }
  function fail(e: unknown) {
    if (closed) return
    close()
    notify.error(message(e))
  }
  function pause(value: boolean) {
    if (closed) return
    if (paused === value) return
    paused = value
    if (ready) {
      try {
        if (value) {
          engine?.pause()
          notify.waiting(false)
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
    position = Math.min(media.duration, plan.offset + elapsed)
    notify.position(position)
  }
  async function beat() {
    if (closed || !plan || working) return
    working = true
    try {
      const next = await client.api<Plan>('heartbeat', { id: plan.stream.id, position })
      if (closed) return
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
      const result: Plan = await client.api('heartbeat', { id: plan.stream.id, position })
      if (!active()) return
      if (result.stream.state === 'error') throw Error(result.stream.error || 'Cannot open this stream.')
      plan = { ...result, options: next.options }
    }
    for (const create of platform.players(media, adaptive, position)) {
      let replaced = false
      const events: VideoEvents = {
        waiting: (loading) => {
          if (active() && !replaced && !(ready && paused && loading)) notify.waiting(loading)
        },
        end: () => {
          if (!active() || replaced) return
          position = media.duration
          close()
          notify.end()
        },
        error: () => {
          if (active() && !replaced) fail(Error('Video playback stopped. Try again.'))
        },
      }
      let timeout = 0
      try {
        engine = create(host, events)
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
        ready = true
        if (paused) engine.pause()
        notify.info(plan, engine.name, quality, engine.buffered())
        notify.waiting(false)
        return
      } catch {
        if (!active()) return
        replaced = true
        engine?.close()
        engine = undefined
      } finally {
        clearTimeout(timeout)
      }
    }
    if (!adaptive) {
      quality = 'Auto'
      return open(false)
    }
    throw Error('This TV could not play the stream.')
  }
  async function open(allowDirect: boolean): Promise<void> {
    const caps = await platform.capabilities(media)
    if (closed) return
    const body = {
      ...caps,
      media: media.id,
      position,
      audio: request.audio,
      direct: allowDirect && caps.direct,
      previous: plan?.stream.id ?? request.previous,
    }
    let next: Plan
    try {
      next = await client.api('play', { ...body, quality })
    } catch (e) {
      if (closed || quality === 'Auto') throw e
      quality = 'Auto'
      next = await client.api('play', { ...body, quality })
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
  return { close, pause }
}
