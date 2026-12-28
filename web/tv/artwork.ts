type Cover = {
  url?: string
  bytes: number
  expires: number
  users: Set<(url: string) => void>
}

// Share in-flight downloads and stable blob URLs across the TV's views.
// Only mounted, visible images need to keep their decoded pixels.
export class Artwork {
  private entries = new Map<string, Cover>()
  private bytes = 0

  constructor(
    private load: (path: string) => Promise<Blob>,
    private limit = 64,
    private budget = 24 * 1024 * 1024,
  ) {}

  has(path: string) {
    return this.entries.has(path)
  }

  acquire(path: string, show: (url: string) => void) {
    let entry = this.entries.get(path)
    if (entry && !entry.users.size && entry.expires < Date.now()) {
      this.remove(path, entry)
      entry = undefined
    }
    if (entry) {
      this.entries.delete(path)
      this.entries.set(path, entry)
    } else {
      entry = { bytes: 0, expires: Infinity, users: new Set() }
      this.entries.set(path, entry)
      void this.download(path, entry)
    }
    const current = entry
    current.users.add(show)
    if (current.url) show(current.url)
    return () => {
      current.users.delete(show)
      this.trim()
    }
  }

  private async download(path: string, entry: Cover) {
    try {
      const blob = await this.load(path)
      if (this.entries.get(path) !== entry) return
      entry.url = URL.createObjectURL(blob)
      entry.expires = Date.now() + 10 * 60 * 1000
      entry.bytes = blob.size
      this.bytes += blob.size
      for (const show of entry.users) show(entry.url)
      this.trim()
    } catch {
      if (this.entries.get(path) === entry) this.remove(path, entry)
    }
  }
  private trim() {
    for (const [path, entry] of this.entries) {
      if (this.entries.size <= this.limit && this.bytes <= this.budget) break
      if (!entry.users.size) this.remove(path, entry)
    }
  }
  private remove(path: string, entry: Cover) {
    if (entry.url) URL.revokeObjectURL(entry.url)
    this.bytes -= entry.bytes
    this.entries.delete(path)
  }
  clear() {
    for (const [path, entry] of this.entries) this.remove(path, entry)
  }
}
