// Developer tool only. Never expose the TV's inspector directly to a browser.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

const [mode, host, port] = process.argv.slice(2)
const local = 'http://127.0.0.1:3974'
function stop(message: string): never {
  console.error('Kino TV: ' + message)
  process.exit(1)
}
if (!isIPv4(host) || !['remote', 'screenshot'].includes(mode)) stop('Provide the TV IPv4 address with --host')
function validPort(value: string) {
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535
}
if (port && !validPort(port)) stop('Invalid inspector port')
if (mode === 'remote') {
  const existing = await fetch(local, { signal: AbortSignal.timeout(1000), redirect: 'error' }).catch(
    () => null,
  )
  if (existing) {
    const attached = existing.headers.get('X-Kino-Inspector')?.split(':')
    if (attached?.[0] === host && (!port || attached[1] === port)) {
      console.log('Kino is already connected. Open ' + local)
      process.exit(0)
    }
    stop('Port 3974 is in use. Stop the other local server first.')
  }
}

function launch() {
  const serial = host + ':26101'
  function sdb(...args: string[]) {
    const { stdout, stderr, error, status, signal } = spawnSync('sdb', args, {
      encoding: 'utf8',
      timeout: 8000,
    })
    const output = [stdout, stderr].filter(Boolean).join('\n').trim()
    const code = error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') stop('Install SDB or set TIZEN_SDK_PATH to your Tizen SDK.')
    if (code === 'ETIMEDOUT') stop('SDB timed out. Check Developer Mode and the TV connection.')
    if (error || status !== 0) stop(output || error?.message || 'SDB exited with ' + (signal || status))
    return output
  }
  const connection = sdb('connect', serial)
  if (/failed|refused|cannot connect|offline/i.test(connection)) stop(connection)
  const output = sdb('-s', serial, 'shell', '0', 'debug', 'KinoTV0001.Kino')
  const match = output.match(/port:\s*(\d+)/)
  if (match && validPort(match[1])) return match[1]
  stop(
    (output ? output + '\n' : '') +
      'No inspector port returned. If Kino is open, close it on the TV or pass --port for its debug session.',
  )
}

type Target = { title: string; url: string; webSocketDebuggerUrl: string }
async function findKino(inspector: string) {
  const address = host + ':' + inspector
  try {
    const response = await fetch('http://' + address + '/json/list', {
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    })
    if (!response.ok) return
    const pages = (await response.json()) as Target[]
    return pages.find(
      (p) =>
        p.title === 'Kino' &&
        p.url.startsWith('file:') &&
        p.webSocketDebuggerUrl.startsWith('ws://' + address + '/devtools/page/'),
    )?.webSocketDebuggerUrl
  } catch {
    // A cached port can go away whenever the TV app closes.
    return
  }
}

const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'kino', 'tv', host + '.port')
async function connect() {
  let inspector =
    port ||
    (await Bun.file(cache)
      .text()
      .catch(() => ''))
  let endpoint = validPort(inspector) ? await findKino(inspector) : undefined
  if (!endpoint && !port) {
    inspector = launch()
    // The inspector can start listening before the page has its title.
    for (let n = 0; n < 10; n++) {
      endpoint = await findKino(inspector)
      if (endpoint) break
      await Bun.sleep(300)
    }
  }
  if (!endpoint)
    stop(`No Kino inspector at ${host}:${inspector}. Check the TV or close Kino and run without --port.`)
  const socket = new WebSocket(endpoint)
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close()
      reject(Error('TV inspector timed out'))
    }, 5000)
    socket.onopen = () => {
      clearTimeout(timeout)
      resolve()
    }
    socket.onerror = () => {
      clearTimeout(timeout)
      reject(Error('Cannot open Kino inspector'))
    }
  })
  // Remember only the port after the TV accepted the connection. A read-only
  // cache should never prevent access to the live session.
  await Bun.write(cache, inspector).catch(() => console.warn('Could not remember the TV inspector port.'))
  return { socket, inspector }
}
const { socket, inspector } = await connect().catch((e) => stop(e.message))
console.log('For this session, reuse --host ' + host + ' --port ' + inspector)
let sequence = 0
const pending = new Map<number, (value: unknown, error?: string) => void>()
socket.onmessage = ({ data }) => {
  const { id, result, error } = JSON.parse(data)
  pending.get(id)?.(result, error?.message)
}
socket.onclose = () => {
  for (const finish of pending.values()) finish(null, 'Kino closed')
}
function send<T = void>(method: string, params: object = {}) {
  return new Promise<T>((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(Error('Kino closed'))
    const id = ++sequence
    const timeout = setTimeout(() => pending.get(id)?.(null, 'TV timed out'), 5000)
    pending.set(id, (result, error) => {
      pending.delete(id)
      clearTimeout(timeout)
      if (error) reject(Error(error))
      else resolve(result as T)
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function capture() {
  const { data } = await send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 90 })
  return Buffer.from(data, 'base64')
}
if (mode === 'screenshot') {
  try {
    const dir = join(homedir(), 'Pictures', 'Kino')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'kino-' + new Date().toISOString().replaceAll(':', '-') + '.jpg')
    writeFileSync(path, await capture(), { mode: 0o600, flag: 'wx' })
    console.log(path)
  } finally {
    socket.close()
  }
} else {
  const keys = new Map(
    Object.entries({
      ArrowUp: 38,
      ArrowDown: 40,
      ArrowLeft: 37,
      ArrowRight: 39,
      Enter: 13,
      ContextMenu: 93,
      Escape: 10009,
      MediaPlayPause: 10252,
    }),
  )
  const html = await Bun.file(join(import.meta.dir, 'tv-remote.html')).text()
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 3974,
    maxRequestBodySize: 1024,
    async fetch(request) {
      const url = new URL(request.url)
      if (request.headers.get('host') !== new URL(local).host) return new Response(null, { status: 403 })
      if (request.method === 'GET' && url.pathname === '/tv-remote.svg')
        return new Response(Bun.file(join(import.meta.dir, 'tv-remote.svg')), { headers })
      if (request.method === 'GET' && url.pathname === '/dm-sans.woff2')
        return new Response(
          Bun.file(
            join(
              import.meta.dir,
              '../node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
            ),
          ),
        )
      if (request.method === 'GET' && url.pathname === '/')
        return new Response(html, {
          headers: {
            ...headers,
            'X-Kino-Inspector': host + ':' + inspector,
            'Content-Type': 'text/html; charset=utf-8',
          },
        })
      if (request.method !== 'POST' || request.headers.get('origin') !== local)
        return new Response(null, { status: 403 })
      try {
        if (url.pathname === '/frame')
          return new Response(await capture(), { headers: { ...headers, 'Content-Type': 'image/jpeg' } })
        if (url.pathname === '/click') {
          const { x, y } = await request.json()
          if (![x, y].every((v) => Number.isFinite(v) && v >= 0 && v < 1))
            return new Response(null, { status: 400 })
          const { layoutViewport: v } = await send<{
            layoutViewport: { clientWidth: number; clientHeight: number }
          }>('Page.getLayoutMetrics')
          for (const type of ['mousePressed', 'mouseReleased']) {
            await send('Input.dispatchMouseEvent', {
              type,
              x: x * v.clientWidth,
              y: y * v.clientHeight,
              button: 'left',
              clickCount: 1,
            })
          }
        } else if (url.pathname === '/key') {
          const key = await request.text()
          if (!keys.has(key)) return new Response(null, { status: 400 })
          const events = url.searchParams.has('up')
            ? ['keyUp']
            : url.searchParams.has('down')
              ? ['keyDown']
              : ['keyDown', 'keyUp']
          for (const type of events)
            await send('Input.dispatchKeyEvent', {
              type,
              key,
              code: key,
              windowsVirtualKeyCode: keys.get(key),
            })
        } else return new Response(null, { status: 404 })
        return new Response(null, { status: 204 })
      } catch {
        return new Response(null, { status: 502 })
      }
    },
  })
  socket.addEventListener('close', () => {
    console.log('The Kino inspector closed. Run the command again to reconnect.')
    void server.stop(true)
  })
  console.log('Open ' + local + ' to control Kino. Press Ctrl+C here to stop.')
}
