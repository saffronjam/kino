import { PlaybackTrace } from '../shared/playback-trace'
import { expect, test } from 'bun:test'
import { defaultPreferences } from '../src/settings'
import { Artwork } from '../tv/artwork'
import { distance } from '../tv/navigation'
import { nativePlayer, type AVPlay } from '../tv/platforms/samsung/playback'
import { TVClient } from '../tv/client'

test('directional navigation prefers the nearest tile in the same row', () => {
  const box = { left: 0, right: 200, top: 0, bottom: 200 }
  const column = { left: 220, right: 420, top: 0, bottom: 100 }
  expect(distance(box, column, 'left')).toBe(Infinity)
  expect(distance(box, column, 'right')).toBeLessThan(
    distance(box, { ...column, top: 220, bottom: 320 }, 'right'),
  )
  expect(distance(column, box, 'left')).toBeFinite()
  expect(distance(column, { ...column, top: 120, bottom: 200 }, 'down')).toBe(20)
})

function fixture(track?: number) {
  const calls: string[] = []
  let prepare = () => {},
    seek = () => {}
  let listener: Parameters<AVPlay['setListener']>[0]
  const av: AVPlay = {
    open: () => calls.push('open'),
    close: () => calls.push('close'),
    play: () => calls.push('play'),
    pause: () => calls.push('pause'),
    setDisplayRect: () => {},
    setDisplayMethod: () => {},
    setListener: (next) => {
      listener = next
    },
    prepareAsync: (ready) => {
      prepare = ready
    },
    seekTo: (ms, ready) => {
      calls.push('seek ' + ms)
      seek = ready
    },
    getCurrentStreamInfo: track === undefined ? undefined : () => [{ type: 'AUDIO', index: track }],
    getCurrentTime: () => 12345,
  }
  const host = {
    ownerDocument: {
      createElement: () => ({
        remove() {
          calls.push('remove')
        },
      }),
    },
    append() {},
  } as unknown as HTMLElement
  const player = nativePlayer(av, host, {
    diagnostic: (kind, value) =>
      calls.push(
        kind + (value === undefined ? '' : ' ' + (typeof value === 'object' ? JSON.stringify(value) : value)),
      ),
    waiting: () => calls.push('loading'),
    end: () => calls.push('end'),
    error: () => calls.push('error'),
  })
  return { player, calls, prepare: () => prepare(), seek: () => seek(), events: () => listener }
}
test('Samsung prepares and seeks in milliseconds before starting playback', async () => {
  const f = fixture()
  const opened = f.player.open('https://kino.example.org/video', false, 12.345, 30)
  expect(f.calls).toEqual(['open'])
  f.prepare()
  expect(f.calls).toEqual(['open', 'seek 12345'])
  f.seek()
  await opened
  expect(f.player.position()).toBe(12.345)
  f.player.pause()
  f.player.play()
  f.events().onstreamcompleted()
  f.player.close()
  expect(f.calls.slice(2)).toEqual(['seeked 12.345', 'play', 'pause', 'play', 'end', 'close', 'remove'])
})
test('Back during preparation cancels playback and ignores late TV events', async () => {
  const f = fixture()
  const opened = f.player.open('https://kino.example.org/video', true, 1, 25)
  f.player.close()
  await expect(opened).rejects.toThrow('closed')
  f.prepare()
  f.events().onbufferingstart()
  f.events().onerror()
  f.events().onstreamcompleted()
  f.player.close()
  expect(f.calls).toEqual(['open', 'close', 'remove'])
})
test('concurrent TV requests share one refresh and omit browser credentials', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname.endsWith('/refresh')) {
        rotations++
        return Response.json({ version: 1, access: 'access', refresh: 'new', expires: 900 })
      }
      return Response.json({
        authorized: req.headers.get('authorization') === 'Bearer access',
        cookies: req.headers.has('cookie'),
      })
    },
  })
  let rotations = 0
  const storage = new Map<string, string>()
  const client = new TVClient(
    server.url.origin,
    {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    () => {},
  )
  storage.set('kino.tv.' + server.url.origin, 'old')
  try {
    const result = await Promise.all([client.api('profile'), client.api('library')])
    for (const row of result) expect(row).toEqual({ authorized: true, cookies: false })
    expect(rotations).toBe(1)
    expect([...storage.values()]).toEqual(['new'])
  } finally {
    server.stop(true)
  }
})

test('TV artwork shares downloads, holds active covers and evicts unused entries', async () => {
  let loads = 0
  const cache = new Artwork(
    async (path) => {
      loads++
      return new Blob([path])
    },
    2,
    8,
  )
  const shown: string[] = []
  const release = cache.acquire('A', (url) => shown.push(url))
  const duplicate = cache.acquire('A', (url) => shown.push(url))
  await Bun.sleep(0)
  expect(loads).toBe(1)
  expect(shown[0]).toStartWith('blob:')
  expect(shown[1]).toBe(shown[0])
  duplicate()
  cache.acquire('B', () => {})()
  await Bun.sleep(0)
  cache.acquire('C', () => {})()
  await Bun.sleep(0)
  expect(cache.has('B')).toBe(false)
  expect(cache.has('A')).toBe(true)
  release()
  cache.acquire('A', (url) => shown.push(url))()
  expect(shown[2]).toBe(shown[0])
  cache.acquire('too large', () => {})()
  await Bun.sleep(0)
  expect(cache.has('too large')).toBe(false)
  cache.clear()
})
test('disconnecting prevents a pending image from reaching the next viewer', async () => {
  const cache = new Artwork(async () => new Blob(['A']))
  let shown = false
  cache.acquire('A', () => {
    shown = true
  })
  cache.clear()
  await Bun.sleep(0)
  expect(shown).toBe(false)
  expect(cache.has('A')).toBe(false)
})

test('TV preferences stay with the pairing on a read-only server and transfer only on explicit save', async () => {
  const storage = new Map<string, string>()
  let writable = false
  let stored: unknown
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path.endsWith('/refresh'))
        return Response.json({ access: 'test', refresh: 'next', expires: 900, version: 1 })
      if (path.endsWith('/profile'))
        return Response.json({ name: 'Sam', canSavePreferences: writable, prefs: stored ?? {} })
      if (path.endsWith('/preferences')) stored = await req.json()
      return Response.json({})
    },
  })
  const origin = server.url.origin
  const client = () =>
    new TVClient(
      origin,
      {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: (key) => storage.delete(key),
      },
      () => {},
    )
  const tv = client()
  storage.set('kino.tv.' + origin, 'paired')
  try {
    const prefs = { ...defaultPreferences, size: 'Large' }
    await tv.savePreferences(await tv.profile(), prefs)
    expect((await client().profile()).prefs).toEqual(prefs)
    writable = true
    const upgraded = await tv.profile()
    expect(upgraded.localPreferences).toBe(true)
    expect(stored).toBeUndefined()
    await tv.savePreferences(upgraded, prefs)
    expect(stored).toEqual(prefs)
    expect((await tv.profile()).localPreferences).toBeUndefined()
    await tv.savePreferences({ ...upgraded, canSavePreferences: false }, prefs)
    await tv.logout()
    expect(storage.size).toBe(0)
  } finally {
    server.stop(true)
  }
})

test('TV artwork prioritizes visible tiles, cancels unused work and limits parallel loads', async () => {
  const requests: string[] = []
  const pending = new Map<string, () => void>()
  const cache = new Artwork(
    (path, signal) =>
      new Promise<Blob>((resolve, reject) => {
        requests.push(path)
        pending.set(path, () => resolve(new Blob([path])))
        signal.addEventListener('abort', () => {
          pending.delete(path)
          reject(Error('aborted'))
        })
      }),
  )
  const shown = new Set<string>()
  const acquire = (path: string, rank: number) =>
    cache.acquire(
      path,
      () => shown.add(path),
      () => rank,
    )
  acquire('hidden', 0)
  acquire('overscan', 1)
  const cancel = acquire('first', 2)
  for (const name of ['two', 'three', 'four', 'five']) acquire(name, 2)
  await Bun.sleep(0)
  expect(requests).toEqual(['first', 'two', 'three', 'four'])
  cancel()
  await Bun.sleep(90)
  expect(pending.has('first')).toBe(false)
  expect(requests.at(-1)).toBe('five')
  for (const finish of pending.values()) finish()
  await Bun.sleep(0)
  expect(requests.at(-1)).toBe('overscan')
  expect(shown.size).toBe(4)
  expect(requests).not.toContain('hidden')
  cache.clear()
})

test('TV artwork recovers from transport and decode failures without remounting', async () => {
  let calls = 0
  const cache = new Artwork(async () => {
    if (!calls++) throw Error('offline')
    return new Blob(['image'])
  })
  const urls: string[] = []
  cache.acquire('image', (url) => urls.push(url))
  await Bun.sleep(0)
  expect(urls.length).toBe(0)
  cache.reconnect()
  await Bun.sleep(0)
  expect(urls.length).toBe(1)
  expect(cache.broken('image', urls[0])).toBe(true)
  expect(cache.broken('image', urls[0])).toBe(false)
  cache.reconnect()
  await Bun.sleep(0)
  expect(urls.length).toBe(2)
  expect(urls[0]).not.toBe(urls[1])
  cache.clear()
})

test('TV covers load during a fade and paint after the latest transition ends or cancels', async () => {
  const first = Promise.withResolvers<Animation>()
  const second = Promise.withResolvers<Animation>()
  const shown: string[] = []
  let loads = 0
  const cache = new Artwork(async () => {
    loads++
    return new Blob(['image'])
  })
  cache.deferPaint({ finished: first.promise } as Animation)
  cache.acquire('A', (url) => shown.push(url))
  await Bun.sleep(0)
  expect(loads).toBe(1)
  expect(shown).toHaveLength(0)
  cache.deferPaint({ finished: second.promise } as Animation)
  first.reject()
  cache.acquire('A', (url) => shown.push(url))
  await Bun.sleep(0)
  expect(shown).toHaveLength(0)
  second.resolve({} as Animation)
  await Bun.sleep(0)
  expect(shown).toHaveLength(2)
  expect(shown[0]).toBe(shown[1])
  expect(loads).toBe(1)
  cache.clear()
})

test('hidden TV tiles share a download and wait to decode until visible', async () => {
  let loads = 0
  let priority = 0
  const shown: string[] = []
  const cache = new Artwork(async () => {
    loads++
    return new Blob(['image'])
  })
  cache.acquire(
    'A',
    (url) => shown.push(url),
    () => priority,
  )
  cache.acquire(
    'A',
    (url) => shown.push(url),
    () => 2,
  )
  await Bun.sleep(0)
  expect(shown).toHaveLength(1)
  priority = 2
  cache.schedule()
  await Bun.sleep(0)
  expect(shown).toHaveLength(2)
  expect(shown[1]).toBe(shown[0])
  expect(loads).toBe(1)
  cache.clear()
})

test('native diagnostics report safe error categories and ignore closed players', async () => {
  const f = fixture(3)
  const opened = f.player.open('https://kino.example.org/video', false, 0, 45)
  f.prepare()
  await opened
  f.events().onevent('PLAYER_MSG_HTTP_ERROR_CODE', '503')
  f.events().onerrormsg('PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC')
  f.events().onerrormsg('PLAYER_ERROR_AUDIO_secret?url=private')
  f.events().onerror('PLAYER_ERROR_CONNECTION_FAILED')
  f.player.close()
  f.events().onevent('PLAYER_MSG_HTTP_ERROR_CODE', '404')
  expect(f.calls.slice(2)).toEqual([
    'av_audio_track 3',
    'av_http {"http_status":503,"fatal":false}',
    'av_audio_error {"code":"PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC","fatal":false}',
    'av_audio_error {"fatal":false}',
    'av_connection_error {"code":"PLAYER_ERROR_CONNECTION_FAILED","fatal":true}',
    'error',
    'close',
    'remove',
  ])
})

test('playout events survive a failed heartbeat, stay ordered and are bounded', () => {
  const trace = new PlaybackTrace()
  trace.event('avplay', 0)
  const first = trace.take()
  trace.event('pause', 2)
  trace.retry(first.events)
  const second = trace.take()
  expect(second.player).toBe(first.player)
  expect(second.player).toMatch(/^[a-f0-9]{32}$/)
  expect(second.events.map((e) => e.seq)).toEqual([1, 2])
  expect(trace.take().events).toEqual([])
  for (let i = 0; i < 50; i++) trace.event('seek', i, i + 10)
  const batch = trace.take()
  expect(batch.events.length).toBe(32)
  expect(batch.events.at(-1)?.value).toBe(59)
  expect(new PlaybackTrace().take().player).not.toBe(first.player)
})
