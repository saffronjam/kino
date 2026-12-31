import { PlaybackExpired } from '../shared/playback'
import { Artwork, MissingArtwork } from './artwork'
import { CoverStore } from './cover-store'
import type { Platform } from './platforms/platform'
import type { Preferences } from '../src/settings'

type Tokens = { access: string; refresh: string; expires: number; version: number }
export type Pairing = { device: string; code: string; interval: number; expires: number; version: number }
export type Profile = {
  serverVersion?: string
  name: string
  device: string
  prefs: Partial<Preferences>
  version: number
  canSavePreferences?: boolean
  localPreferences?: boolean
}

export class TVClient {
  private covers?: CoverStore
  readonly artwork = new Artwork((path, signal) => {
    const download = () => this.asset(path, signal)
    return this.covers ? this.covers.load(path, download, signal) : download().then((r) => r.blob)
  })
  brokenCover(path: string, url: string) {
    if (this.artwork.broken(path, url)) this.covers?.forget(path)
  }
  private access = ''
  private expiry = 0
  private rotating?: Promise<void>
  private readonly key: string
  constructor(
    readonly origin: string,
    private storage: Platform['storage'],
    private signedOut: () => void,
  ) {
    this.key = 'kino.tv.' + origin
  }
  get paired() {
    return Boolean(this.storage.getItem(this.key))
  }
  private save(tokens: Tokens) {
    if (tokens.version !== 1) throw Error('Update Kino TV to connect to this server.')
    this.storage.setItem(this.key, tokens.refresh)
    this.access = tokens.access
    this.expiry = Date.now() + 1000 * (tokens.expires - 30)
  }
  private clearArtwork() {
    this.artwork.clear()
    CoverStore.remove(this.storage, this.key + '.covers', this.covers)
    this.covers = undefined
  }
  private clear() {
    this.clearArtwork()
    this.storage.removeItem(this.key)
    this.storage.removeItem(this.key + '.prefs')
    this.access = ''
    this.expiry = 0
    this.signedOut()
  }
  private async request(path: string, body?: unknown, access?: string, signal?: AbortSignal) {
    const headers = new Headers()
    if (access) headers.set('Authorization', 'Bearer ' + access)
    if (body !== undefined) headers.set('Content-Type', 'application/json')
    const controller = signal ? undefined : new AbortController()
    const timer = controller && setTimeout(() => controller.abort(), 12000)
    try {
      return await fetch(this.origin + '/api/tv/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        body: JSON.stringify(body),
        headers,
        signal: signal ?? controller?.signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        keepalive: path === 'heartbeat' || path === 'prepare',
      })
    } catch {
      throw Error('Cannot reach Kino. Check the TV’s network connection.')
    } finally {
      clearTimeout(timer)
    }
  }
  private async result<T>(r: Response): Promise<T> {
    if (r.status === 404 || r.status === 405) throw Error('This server needs an update to support Kino TV.')
    if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || 'Request failed. Please try again.')
    return r.json()
  }
  async start() {
    const pair = await this.result<Pairing>(await this.request('pair/start', {}))
    if (pair.version !== 1) throw Error('Update Kino TV to connect to this server.')
    return pair
  }
  async poll(device: string) {
    const data = await this.result<Tokens | { expired: true } | { pending: true; interval: number }>(
      await this.request('pair/poll', { device }),
    )
    if ('access' in data) {
      this.clearArtwork()
      this.storage.removeItem(this.key + '.prefs')
      this.save(data)
      return 'approved'
    }
    return 'expired' in data ? 'expired' : data.interval
  }
  private renew() {
    if (!this.rotating) {
      this.rotating = this.rotate().finally(() => {
        this.rotating = undefined
      })
    }
    return this.rotating
  }
  private async rotate() {
    const refresh = this.storage.getItem(this.key)
    if (!refresh) throw Error('Pair this TV again.')
    const res = await this.request('refresh', { refresh })
    if (res.status === 401) {
      this.clear()
      throw Error('Pair this TV again.')
    }
    const tokens = await this.result<Tokens>(res)
    if (this.storage.getItem(this.key) === refresh) this.save(tokens)
  }
  private async authorized(path: string, body?: unknown, signal?: AbortSignal) {
    if (Date.now() >= this.expiry) await this.renew()
    const token = this.access
    let r = await this.request(path, body, token, signal)
    if (r.status === 401 && this.paired) {
      if (this.access === token) await this.renew()
      r = await this.request(path, body, this.access, signal)
    }
    return r
  }
  async api<T>(path: string, body?: unknown) {
    const response = await this.authorized(path, body)
    if (path === 'heartbeat' && response.status === 410) throw new PlaybackExpired()
    return this.result<T>(response)
  }
  async profile() {
    const profile = await this.api<Profile>('profile')
    if (!this.covers && this.paired) this.covers = CoverStore.open(this.storage, this.key + '.covers')
    // Older servers only expose a read-only profile. Keep the paired TV's
    // settings until the viewer explicitly saves them to an upgraded server.
    const local = this.storage.getItem(this.key + '.prefs')
    if (local) {
      try {
        const { name, prefs } = JSON.parse(local)
        if (profile.name === name) return { ...profile, prefs, localPreferences: true }
      } catch {
        this.storage.removeItem(this.key + '.prefs')
      }
    }
    return profile
  }
  async savePreferences(profile: Profile, prefs: Preferences) {
    if (profile.canSavePreferences) {
      await this.api('preferences', prefs)
      this.storage.removeItem(this.key + '.prefs')
    } else {
      this.storage.setItem(this.key + '.prefs', JSON.stringify({ name: profile.name, prefs }))
    }
  }
  async asset(path: string, signal?: AbortSignal) {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort)
    const timer = setTimeout(abort, 12000)
    try {
      const r = await this.authorized(path.replace(/^\/api\//, ''), undefined, controller.signal)
      if (r.status >= 400 && r.status < 500 && ![408, 429].includes(r.status)) throw new MissingArtwork()
      if (!r.ok) throw Error('Asset unavailable')
      const blob = await r.blob()
      return { blob, cacheable: !r.headers.get('cache-control')?.includes('no-store') }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
  async logout() {
    await this.api('logout', {})
    this.clear()
  }
}
