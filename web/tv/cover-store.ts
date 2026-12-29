import type { Platform } from './platforms/platform'

// The TV restarts with a rotated access token. Keep only cover images on disk,
// in a separate database per pairing, and only read them after authentication.
const lifetime = 60 * 60 * 1000
const budget = 24 * 1024 * 1024
const limit = 64

export class CoverStore {
  private db?: IDBDatabase
  private ready: Promise<void>
  private closed = false

  static open(storage: Platform['storage'], key: string) {
    try {
      if (!globalThis.indexedDB) return
      let scope = storage.getItem(key)
      if (!scope) {
        scope = crypto.getRandomValues(new Uint32Array(4)).join('-')
        storage.setItem(key, scope)
      }
      return new CoverStore(key + '.' + scope)
    } catch {
      return undefined
    }
  }

  private constructor(name: string) {
    this.ready = new Promise<void>((resolve) => {
      const open = indexedDB.open(name, 1)
      open.onupgradeneeded = () => {
        open.result
          .createObjectStore('covers', { keyPath: ['saved', 'bytes', 'path'] })
          .createIndex('path', 'path')
      }
      open.onsuccess = () => {
        if (this.closed) open.result.close()
        else {
          this.db = open.result
          open.result.onversionchange = () => open.result.close()
        }
        resolve()
      }
      // A slow or unavailable store must never block the TV's first render.
      open.onerror = open.onblocked = () => resolve()
      setTimeout(resolve, 150)
    }).catch(() => {})
  }

  async load(path: string, download: () => Promise<Blob>): Promise<Blob> {
    await this.ready
    if (this.closed) throw Error('TV disconnected')
    const db = this.db
    if (!db) return download()
    const hit = await new Promise<Blob | undefined>((resolve) => {
      const read = db.transaction('covers').objectStore('covers').index('path').get(path)
      read.onsuccess = () => {
        const value = read.result
        const age = value ? Date.now() - value.saved : Infinity
        resolve(age >= 0 && age < lifetime ? value.blob : undefined)
      }
      read.onerror = () => resolve(undefined)
    }).catch(() => undefined)
    if (this.closed) throw Error('TV disconnected')
    if (hit) return hit
    const blob = await download()
    if (!this.closed && blob.size <= budget) this.save(db, path, blob)
    return blob
  }

  private save(db: IDBDatabase, path: string, blob: Blob) {
    try {
      const store = db.transaction('covers', 'readwrite').objectStore('covers')
      const saved = Date.now()
      // Fetch only the small, time-ordered keys in one operation. Evict
      // older entries in the same transaction, without reading their blobs.
      const keys = store.getAllKeys()
      store.put({ path, blob, saved, bytes: blob.size })
      keys.onsuccess = () => {
        let bytes = blob.size
        let count = 1
        for (const key of keys.result.reverse()) {
          const [time, size, name] = key as [number, number, string]
          if (name === path && time === saved && size === blob.size) continue
          if (
            name === path ||
            time > saved ||
            saved - time >= lifetime ||
            count >= limit ||
            bytes + size > budget
          ) {
            store.delete(key)
          } else {
            count++
            bytes += size
          }
        }
      }
    } catch {
      // Some TV runtimes can't persist blobs. The memory cache still works.
    }
  }

  static remove(storage: Platform['storage'], key: string, store?: CoverStore) {
    if (store) {
      store.closed = true
      store.db?.close()
      store.db = undefined
    }
    const scope = storage.getItem(key)
    storage.removeItem(key)
    try {
      if (scope) indexedDB.deleteDatabase(key + '.' + scope)
    } catch {
      // The next pairing always starts with a new scope.
    }
  }
}
