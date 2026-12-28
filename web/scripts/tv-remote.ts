// Developer tool only. Never expose the TV's inspector directly to a browser.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

const [mode, host, port] = process.argv.slice(2)
if (!isIPv4(host) || !['remote', 'screenshot'].includes(mode))
  throw Error('Provide the TV IPv4 address with --host')
function launch() {
  const serial = host + ':26101'
  const sdb = (...args: string[]) => execFileSync('sdb', args, { encoding: 'utf8', timeout: 8000 })
  sdb('connect', serial)
  try {
    const output = sdb('-s', serial, 'shell', '0', 'debug', 'KinoTV0001.Kino')
    const match = output.match(/port:\s*(\d+)/)
    if (match) return match[1]
  } catch {
    /* An already running widget cannot be launched again. */
  }
  throw Error('Close Kino on the TV first, or use --port for an open debug session.')
}

const inspector = port || launch()
if (!/^\d{1,5}$/.test(inspector) || Number(inspector) > 65535 || !Number(inspector))
  throw Error('Invalid inspector port')
const address = host + ':' + inspector
type Target = { title: string; url: string; webSocketDebuggerUrl: string }
async function connect() {
  // The inspector may start listening before the packaged page has a title.
  for (let n = 0; n < 10; n++) {
    const response = await fetch('http://' + address + '/json/list', {
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    }).catch(() => null)
    if (response?.ok) {
      const pages = (await response.json()) as Target[]
      const page = pages.find((p) => p.title === 'Kino' && p.url.startsWith('file:'))
      if (page?.webSocketDebuggerUrl?.startsWith('ws://' + address + '/devtools/page/')) {
        const ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            ws.close()
            reject(Error('TV inspector timed out'))
          }, 5000)
          ws.onopen = () => {
            clearTimeout(timeout)
            resolve()
          }
          ws.onerror = () => {
            clearTimeout(timeout)
            reject(Error('Cannot open Kino inspector'))
          }
        })
        return ws
      }
    } else if (port) break
    await Bun.sleep(300)
  }
  throw Error('No Kino inspector at ' + address + '. Check the TV or close Kino and run without --port.')
}
const socket = await connect()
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
      Escape: 10009,
      MediaPlayPause: 10252,
    }),
  )
  const local = 'http://127.0.0.1:3974'
  const html = await Bun.file(join(import.meta.dir, 'tv-remote.html')).text()
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 3974,
    maxRequestBodySize: 1024,
    async fetch(request) {
      const url = new URL(request.url)
      if (request.headers.get('host') !== new URL(local).host) return new Response(null, { status: 403 })
      if (request.method === 'GET' && url.pathname === '/')
        return new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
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
          for (const type of ['keyDown', 'keyUp'])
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
