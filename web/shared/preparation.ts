import { useEffect, useEffectEvent } from 'react'
import type { Media } from '../src/api'
import type { Plan } from './playback'

type Reservation = { accepted: boolean; job?: string }
type Context = {
  page: string
  items?: Media[]
  quality: string
  hero?: Media
  playing?: string
  capabilities: (item: Media) => Promise<object>
  post: (body: object) => Promise<Reservation>
}

// One intent per window. Playback takes ownership synchronously, even if
// the server hasn't responded yet. Never wait for speculation to start Play.
type Intent = {
  item: Media
  quality: string
  ticket: string
  pending?: Promise<Reservation>
  release: () => void
  renew?: number
}
let current: Intent | undefined
function detach() {
  const intent = current
  current = undefined
  window.clearInterval(intent?.renew)
  return intent
}
function discard() {
  const previous = detach()
  if (previous?.pending)
    void previous.pending.then((r) => {
      if (r.accepted) previous.release()
    })
}
export async function playPrepared(media: string, open: (ticket?: string) => Promise<Plan>) {
  const intent = current?.item.id === media ? detach() : undefined
  if (!intent?.pending) return open()
  let job: string | undefined
  try {
    const plan = await open(intent.ticket)
    job = plan.stream.job
    return plan
  } finally {
    // When Play wins the race, release the late reservation as soon as
    // both requests finish. The attached job is owned by the player now.
    void intent.pending.then((r) => {
      if (r.accepted && r.job !== job) intent.release()
    })
  }
}

async function begin(item: Media, { quality, post, capabilities }: Context) {
  if (current?.item.id === item.id && current.quality === quality && current.item.position === item.position)
    return
  discard()
  const ticket = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  const release = () => void post({ ticket, release: true }).catch(() => {})
  const intent: Intent = { item, quality, ticket, release }
  current = intent
  try {
    const caps = await capabilities(item)
    if (current !== intent) return
    intent.pending = post({
      ...caps,
      ticket,
      media: item.id,
      position: item.position,
      audio: 0,
      quality,
    }).catch(() => ({ accepted: false }))
    const response = await intent.pending
    if (!response.accepted) {
      if (current === intent) detach()
      return
    }
    if (current !== intent) return
    intent.renew = window.setInterval(async () => {
      const result = await post({ ticket, renew: true }).catch(() => null)
      if (!result?.accepted && current === intent) discard()
    }, 15000)
  } catch {
    if (current === intent) discard()
  }
}

export function usePreparation(context: Context) {
  const latest = useEffectEvent(() => context)
  const { page, hero, playing, quality } = context
  useEffect(() => {
    let timer: number | undefined
    function target(node: EventTarget | null) {
      if (!(node instanceof Element) || node.closest('[inert]')) return
      return node.closest<HTMLElement>('[data-prepare]')?.dataset.prepare
    }
    function select(id?: string) {
      window.clearTimeout(timer)
      if (document.hidden) return discard()
      if (playing) {
        if (current?.item.id !== playing) discard()
        return
      }
      if (hero) return void begin(hero, latest())
      // Allow focus to move between controls on a card or into its hero.
      if (!id) {
        timer = window.setTimeout(discard, 100)
        return
      }
      if (current && current.item.id !== id) discard()
      timer = window.setTimeout(() => {
        const ctx = latest()
        const item = ctx.items?.find((m) => m.id === id)
        if (item) void begin(item, ctx)
      }, 500)
    }
    function move(e: FocusEvent | PointerEvent) {
      if ('pointerType' in e && e.pointerType !== 'mouse') return
      const from = target(e.relatedTarget)
      const to = target(e.target)
      if (to !== from) select(e.type.endsWith('out') ? from : to)
    }
    const refresh = () => select(target(document.activeElement))
    refresh()
    const events = ['focusin', 'focusout', 'pointerover', 'pointerout'] as const
    if (!hero && !playing) for (const name of events) document.addEventListener(name, move)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      for (const name of events) document.removeEventListener(name, move)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [page, hero, playing, quality])
  useEffect(() => {
    window.addEventListener('pagehide', discard)
    return () => {
      window.removeEventListener('pagehide', discard)
      discard()
    }
  }, [])
}
