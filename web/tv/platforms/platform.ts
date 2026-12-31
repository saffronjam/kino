import type { Failure } from '../../shared/player-errors'
import type { EngineEvent } from '../../shared/playback-trace'
import type { Media } from '../../src/api'

export type Key =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'select'
  | 'back'
  | 'play'
  | 'pause'
  | 'toggle'
  | 'stop'
  | 'forward'
  | 'rewind'
export type Listener = (key: Key, heldMs: number) => void
export type Caps = { direct: boolean; hls: boolean; maxHeight: number }
export type VideoEvents = {
  diagnostic?: (kind: EngineEvent, value?: number | Failure) => void
  waiting: (loading: boolean) => void
  end: () => void
  error: () => void
}
export interface Engine {
  readonly name: string
  open(url: string, hls: boolean, start: number, remaining: number): Promise<void>
  position(): number
  buffered(): number | undefined
  play(): void
  pause(): void
  close(): void
}
export type PlayerFactory = (host: HTMLElement, events: VideoEvents) => Engine
export interface Platform {
  name: string
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  subscribe(listener: Listener, release?: (key: Key) => void): () => void
  lifecycle(onVisibility: (active: boolean) => void): () => void
  leave(): void
  capabilities(media: Media): Promise<Caps>
  players(media: Media, hls: boolean, start: number): PlayerFactory[]
}

const keys: Record<string, Key> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'select',
  Escape: 'back',
  Backspace: 'back',
  ' ': 'toggle',
  MediaPlayPause: 'toggle',
  MediaPlay: 'play',
  MediaStop: 'stop',
  MediaPause: 'pause',
  MediaFastForward: 'forward',
  MediaRewind: 'rewind',
  XF86Back: 'back',
}
export function keyboard(fn: Listener, release?: (key: Key) => void, codes: Record<number, Key> = {}) {
  let pressed: Key | undefined
  let started = 0
  function reset() {
    if (pressed) release?.(pressed)
    pressed = undefined
  }
  function up(e: KeyboardEvent) {
    if (pressed === (codes[e.keyCode] || keys[e.key])) reset()
  }
  const handle = (e: KeyboardEvent) => {
    const key = codes[e.keyCode] || keys[e.key]
    if (!key || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
    const editing = e.target instanceof HTMLInputElement
    if (editing && !['up', 'down', 'select', 'back'].includes(key)) return
    if (editing && e.key === 'Backspace') return
    e.preventDefault()
    if (e.repeat && ['back', 'select', 'toggle', 'stop'].includes(key)) return
    const now = performance.now()
    if (key !== pressed) {
      reset()
      pressed = key
      started = now
    }
    fn(key, now - started)
  }
  window.addEventListener('keydown', handle)
  window.addEventListener('keyup', up)
  window.addEventListener('blur', reset)
  return () => {
    window.removeEventListener('keydown', handle)
    window.removeEventListener('keyup', up)
    window.removeEventListener('blur', reset)
  }
}
// A short OK activates the title on release. Consume repeats and the final
// keyup even if opening the menu moved focus while the key was still down.
export function watchGestures() {
  let target: HTMLElement | null = null
  let held = false
  let timer: ReturnType<typeof setTimeout>
  function cancel() {
    clearTimeout(timer)
    target = null
  }
  function show() {
    if (target && document.activeElement === target) {
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    }
    cancel()
  }
  function down(e: KeyboardEvent) {
    if (
      e.key === 'ContextMenu' &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement.hasAttribute('data-watch')
    ) {
      e.preventDefault()
      target = document.activeElement
      show()
      return
    }
    if (e.key !== 'Enter' && e.keyCode !== 13) {
      cancel()
      return
    }
    const node = document.activeElement
    if (!held && (!(node instanceof HTMLElement) || !node.hasAttribute('data-watch'))) return
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat || held || !(node instanceof HTMLElement)) return
    held = true
    target = node
    timer = setTimeout(show, 500)
  }
  function up(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.keyCode !== 13) return
    if (!held) return
    e.preventDefault()
    const node = target
    reset()
    if (node && node === document.activeElement) {
      node.click()
    }
  }
  function reset() {
    held = false
    cancel()
  }
  window.addEventListener('keydown', down, true)
  window.addEventListener('keyup', up, true)
  window.addEventListener('blur', reset)
  window.addEventListener('pagehide', reset)
  document.addEventListener('visibilitychange', reset)
  document.addEventListener('focusout', cancel)
  return () => {
    cancel()
    window.removeEventListener('keydown', down, true)
    window.removeEventListener('keyup', up, true)
    window.removeEventListener('blur', reset)
    window.removeEventListener('pagehide', reset)
    document.removeEventListener('visibilitychange', reset)
    document.removeEventListener('focusout', cancel)
  }
}
export function lifecycle(fn: (active: boolean) => void) {
  // The initial pageshow is not a resume. Some TVs also deliver both
  // pageshow and visibilitychange when returning to the same instance.
  let visible = !document.hidden
  const update = (active: boolean) => {
    if (active === visible) return
    visible = active
    fn(active)
  }
  const change = () => update(!document.hidden)
  const hide = () => update(false)
  document.addEventListener('visibilitychange', change)
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', change)
  return () => {
    document.removeEventListener('visibilitychange', change)
    window.removeEventListener('pagehide', hide)
    window.removeEventListener('pageshow', change)
  }
}
