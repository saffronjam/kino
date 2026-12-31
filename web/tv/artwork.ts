type Cover = {
  url?: string
  bytes: number
  users: Map<(url: string) => void, { priority: () => number; shown: boolean }>
  pending?: AbortController
  abandon?: ReturnType<typeof setTimeout>
  retry?: ReturnType<typeof setTimeout>
  failures: number
}

export class MissingArtwork extends Error {}

// On Tizen, registering even a small IndexedDB blob can block the UI for
// several frames. One worker registers them in order. The cache owns the
// resulting URLs and revokes them as usual, including cancelled loads.
function coverUrls() {
  const direct = (blob: Blob) => Promise.resolve(URL.createObjectURL(blob))
  if (typeof window === 'undefined' || !window.Worker) return direct
  const script = URL.createObjectURL(
    new Blob(['onmessage = e => postMessage(URL.createObjectURL(e.data))'], { type: 'text/javascript' }),
  )
  let worker: Worker
  try {
    // The local Chromium preview has an opaque file origin. It cannot
    // display blob:null URLs minted in another context.
    if (script.startsWith('blob:null/')) return direct
    worker = new Worker(script)
  } catch {
    return direct
  } finally {
    URL.revokeObjectURL(script)
  }
  const pending: Array<(url: string) => void> = []
  worker.onmessage = ({ data }) => pending.shift()?.(data)
  worker.onerror = worker.onmessageerror = () => {
    worker.terminate()
    register = direct
    for (const resolve of pending.splice(0)) resolve('')
  }
  return async (blob: Blob) => {
    const url = await new Promise<string>((resolve) => {
      worker.postMessage(blob)
      pending.push(resolve)
    })
    return url || direct(blob)
  }
}

let register: ReturnType<typeof coverUrls> | undefined

// Visible rows outrank overscan. Hidden views retain their last good images,
// but don't compete with the active surface for network or decode work.
export class Artwork {
  private entries = new Map<string, Cover>()
  private bytes = 0
  private running = 0
  private scheduled = false
  private warming?: ReturnType<typeof setTimeout>
  private fade?: Animation

  constructor(
    private load: (path: string, signal: AbortSignal) => Promise<Blob>,
    // Keep small episode covers across a long round trip. Full-size art
    // hits the byte budget much sooner. Only mounted rows have image nodes.
    private limit = 512,
    private budget = 24 * 1024 * 1024,
  ) {}

  has(path: string) {
    return this.entries.has(path)
  }

  acquire(path: string, show: (url: string) => void, priority = () => 1) {
    let entry = this.entries.get(path)
    if (!entry) {
      entry = { bytes: 0, users: new Map(), failures: 0 }
    }
    this.entries.delete(path)
    this.entries.set(path, entry)
    const current = entry
    const shown = !this.fade && !!current.url && priority() >= 1
    current.users.set(show, { priority, shown })
    if (current.url && shown) show(current.url)
    else this.schedule()
    return () => {
      current.users.delete(show)
      if (!current.users.size && !current.url) {
        if (current.pending) this.abandon(path, current)
        else this.remove(path, current)
      }
      this.trim()
    }
  }

  // Keep loading bytes during a tab crossfade, but don't replace pixels
  // on the moving layers. On Tizen that can stall the compositor for 100ms.
  deferPaint(fade: Animation) {
    this.fade = fade
    const resume = () => {
      if (this.fade !== fade) return
      this.fade = undefined
      this.schedule()
    }
    fade.finished.then(resume, resume)
  }

  private priority(entry: Cover) {
    let rank = 0
    for (const user of entry.users.values()) rank = Math.max(rank, user.priority())
    return rank
  }

  // During a fling or a quick return, a request may already be on the wire.
  // Keep its slot briefly so cancellation doesn't flood the server with replacements.
  private abandon(path: string, entry: Cover) {
    if (entry.abandon || !entry.pending) return
    entry.abandon = setTimeout(() => {
      entry.abandon = undefined
      if (!entry.users.size) this.remove(path, entry)
      else if (!this.priority(entry)) entry.pending?.abort()
    }, 60)
  }

  // Batch changes from the same observer callback before choosing the next load.
  schedule() {
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      const queue = []
      let warm: (() => void) | undefined
      for (const [path, entry] of this.entries) {
        if (entry.url) {
          if (this.fade || !entry.users.size) continue
          // A single download may feed Home, both Movies grids and Search.
          // Avoid decoding and repainting all four surfaces at once.
          const url = entry.url
          for (const [show, user] of entry.users) {
            if (user.shown) continue
            const rank = user.priority()
            if (!rank) continue
            if (rank >= 1) {
              user.shown = true
              show(url)
            } else {
              warm ??= () => {
                user.shown = true
                show(url)
              }
            }
          }
          continue
        }
        if (entry.retry) continue
        const rank = this.priority(entry)
        if (!rank) this.abandon(path, entry)
        else if (!entry.pending && entry.failures < 4) queue.push({ path, entry, rank })
      }
      for (const { path, entry, rank } of queue.sort((a, b) => b.rank - a.rank)) {
        if (this.running >= 4 || (rank < 1 && (this.running || warm || this.warming))) break
        void this.download(path, entry)
      }
      if (warm && !this.running && !this.warming) {
        warm()
        this.warming = setTimeout(() => {
          this.warming = undefined
          this.schedule()
        }, 120)
      }
    })
  }

  // A server can recover without a network 'online' event. Retry exhausted
  // transient failures on the next successful catalog poll.
  resumeFailed() {
    for (const entry of this.entries.values()) {
      if (!entry.url && entry.failures === 4) entry.failures = 0
    }
    this.schedule()
  }

  reconnect() {
    for (const entry of this.entries.values()) {
      if (!entry.url && entry.failures !== Infinity) {
        clearTimeout(entry.retry)
        entry.retry = undefined
        entry.failures = 0
      }
    }
    this.schedule()
  }

  broken(path: string, url: string) {
    const entry = this.entries.get(path)
    if (!entry || entry.url !== url) return false
    this.releaseUrl(entry)
    this.failed(entry, false)
    return true
  }

  private failed(entry: Cover, missing: boolean) {
    entry.failures = missing ? Infinity : entry.failures + 1
    if (entry.failures >= 4) return
    entry.retry = setTimeout(
      () => {
        entry.retry = undefined
        this.schedule()
      },
      350 * 3 ** (entry.failures - 1) + Math.random() * 200,
    )
  }

  private async download(path: string, entry: Cover) {
    const controller = new AbortController()
    entry.pending = controller
    this.running++
    try {
      const blob = await this.load(path, controller.signal)
      if (controller.signal.aborted || this.entries.get(path) !== entry) return
      register ??= coverUrls()
      const url = await register(blob)
      if (controller.signal.aborted || this.entries.get(path) !== entry) {
        URL.revokeObjectURL(url)
        return
      }
      entry.url = url
      entry.bytes = blob.size
      this.bytes += blob.size
      this.trim()
    } catch (e) {
      if (!controller.signal.aborted && this.entries.get(path) === entry)
        this.failed(entry, e instanceof MissingArtwork)
    } finally {
      clearTimeout(entry.abandon)
      entry.abandon = undefined
      entry.pending = undefined
      if (!entry.users.size && !entry.url) this.remove(path, entry)
      this.running--
      this.schedule()
    }
  }
  private trim() {
    for (const [path, entry] of this.entries) {
      if (this.entries.size <= this.limit && this.bytes <= this.budget) break
      if (!entry.users.size && !entry.pending) this.remove(path, entry)
    }
  }
  private releaseUrl(entry: Cover) {
    if (entry.url) URL.revokeObjectURL(entry.url)
    for (const user of entry.users.values()) user.shown = false
    this.bytes -= entry.bytes
    entry.bytes = 0
    entry.url = undefined
  }
  private remove(path: string, entry: Cover) {
    if (this.entries.get(path) !== entry) return
    entry.pending?.abort()
    clearTimeout(entry.abandon)
    clearTimeout(entry.retry)
    this.releaseUrl(entry)
    this.entries.delete(path)
  }
  clear() {
    this.fade = undefined
    clearTimeout(this.warming)
    this.warming = undefined
    for (const [path, entry] of this.entries) this.remove(path, entry)
  }
}
