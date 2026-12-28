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
export type Listener = (key: Key) => void
export type Caps = { direct: boolean; hls: boolean; maxHeight: number }
export type VideoEvents = {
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
  subscribe(listener: Listener): () => void
  lifecycle(onVisibility: (active: boolean) => void): () => void
  exit(): void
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
export function keyboard(fn: Listener, codes: Record<number, Key> = {}) {
  const handle = (e: KeyboardEvent) => {
    const key = codes[e.keyCode] || keys[e.key]
    if (!key || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
    const editing = e.target instanceof HTMLInputElement
    if (editing && !['up', 'down', 'select', 'back'].includes(key)) return
    if (editing && e.key === 'Backspace') return
    e.preventDefault()
    if (e.repeat && ['back', 'select', 'toggle', 'stop'].includes(key)) return
    fn(key)
  }
  window.addEventListener('keydown', handle)
  return () => window.removeEventListener('keydown', handle)
}
export function lifecycle(fn: (active: boolean) => void) {
  const change = () => fn(!document.hidden)
  const hide = () => fn(false)
  document.addEventListener('visibilitychange', change)
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', change)
  return () => {
    document.removeEventListener('visibilitychange', change)
    window.removeEventListener('pagehide', hide)
    window.removeEventListener('pageshow', change)
  }
}
