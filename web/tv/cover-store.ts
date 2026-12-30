import type { Platform } from './platforms/platform'

// Only open this pairing's cover cache after authentication. Store recency
// separately so a hit doesn't rewrite a potentially large blob.
const budget = 64 * 1024 * 1024
const limit = 512
type Key = [saved: number, bytes: number, path: string]
const stores = ['covers', 'usage']

export class CoverStore {
  private db?: IDBDatabase
  private ready: Promise<void>
  private closed = false
  private keys = new Map<string, Key>()
  private bytes = 0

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
      const open = indexedDB.open(name, 2)
      open.onupgradeneeded = (event) => {
        if (!event.oldVersion)
          open.result.createObjectStore('covers', { keyPath: ['saved', 'bytes', 'path'] })
        open.result.createObjectStore('usage', { keyPath: 'path' })
      }
      open.onsuccess = () => {
        const db = open.result
        if (this.closed) {
          db.close()
          return resolve()
        }
        db.onversionchange = () => db.close()
        const tx = db.transaction(stores)
        const keys = tx.objectStore('covers').getAllKeys()
        const usage = tx.objectStore('usage').getAll()
        tx.oncomplete = () => {
          if (this.closed) return db.close()
          const times = new Map<string, number>(usage.result.map(({ path, used }) => [path, used]))
          const used = (key: Key) => times.get(key[2]) ?? key[0]
          const ordered = (keys.result as Key[]).sort((a, b) => used(a) - used(b))
          this.db = db
          for (const key of ordered) {
            this.keys.set(key[2], key)
            this.bytes += key[1]
          }
          resolve()
        }
        tx.onabort = () => {
          db.close()
          resolve()
        }
      }
      open.onerror = open.onblocked = () => resolve()
      // Cold Tizen starts can take several hundred ms to open IndexedDB.
      // Only bypass it if storage stalls. The UI renders independently.
      setTimeout(resolve, 2000)
    }).catch(() => {})
  }

  async load(
    path: string,
    download: () => Promise<{ blob: Blob; cacheable: boolean }>,
    signal: AbortSignal,
  ): Promise<Blob> {
    await this.ready
    if (this.closed || signal.aborted) throw Error('Cancelled')
    const db = this.db
    if (!db) return (await download()).blob
    const key = this.keys.get(path)
    if (key) {
      const hit = await new Promise<Blob | undefined>((resolve) => {
        const read = db.transaction('covers').objectStore('covers').get(key)
        read.onsuccess = () => resolve(read.result?.blob)
        read.onerror = () => resolve(undefined)
      }).catch(() => undefined)
      if (this.closed || signal.aborted) throw Error('Cancelled')
      if (hit && this.keys.get(path) === key) {
        this.keys.delete(path)
        this.keys.set(path, key)
        try {
          db.transaction('usage', 'readwrite').objectStore('usage').put({ path, used: Date.now() })
        } catch {
          /* Persistent storage is optional. */
        }
        return hit
      }
    }
    const { blob, cacheable } = await download()
    if (cacheable && !this.closed && !signal.aborted && blob.size <= budget) this.save(db, path, blob)
    return blob
  }

  private discard(tx: IDBTransaction, path: string) {
    const key = this.keys.get(path)
    if (!key) return
    tx.objectStore('covers').delete(key)
    tx.objectStore('usage').delete(path)
    this.keys.delete(path)
    this.bytes -= key[1]
  }

  forget(path: string) {
    if (!this.db || this.closed) return
    try {
      this.discard(this.db.transaction(stores, 'readwrite'), path)
    } catch {
      /* The TV may have evicted the database. */
    }
  }

  private save(db: IDBDatabase, path: string, blob: Blob) {
    try {
      const tx = db.transaction(stores, 'readwrite')
      this.discard(tx, path)
      const saved = Date.now()
      const bytes = blob.size
      tx.objectStore('covers').put({ path, blob, saved, bytes })
      this.keys.set(path, [saved, bytes, path])
      this.bytes += bytes
      for (const oldest of this.keys.keys()) {
        if (this.keys.size <= limit && this.bytes <= budget) break
        this.discard(tx, oldest)
      }
      tx.onabort = () => {
        // A quota failure rolls back evictions too. Reload the index on next launch.
        this.db = undefined
        db.close()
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
