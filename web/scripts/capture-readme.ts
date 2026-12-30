import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { chromium, type Page } from '@playwright/test'
import type { Media } from '../src/api'
import { defaultPreferences } from '../src/settings'

const root = resolve(import.meta.dir, '../..')
const output = resolve(root, 'docs/images')
const origin = 'https://kino.test'
const scale = 2

// Serve the release UI against an isolated catalogue. No running Kino, passkey or private media needed.
const examples = [
  ['dune-wide', 'Dune: Part Two', 2024, 166, 68],
  ['interstellar-still', 'Interstellar', 2014, 169, 112],
  ['severance-still', 'Severance', 2022, 48, 26, 2, 1],
  ['shogun-still', 'Shōgun', 2024, 61, 43, 1, 4],
  ['blade-still', 'Blade Runner 2049', 2017, 164, 32],
  ['andor-still', 'Andor', 2022, 40, 21, 1, 1],
] as const

const items: Media[] = examples.map(([id, title, year, minutes, watched, season, episode], i) => ({
  id,
  title,
  year,
  season: season ?? null,
  source_kind: episode != null ? 'series' : 'movies',
  episode: episode ?? null,
  duration: minutes * 60,
  position: watched * 60,
  updated: examples.length - i,
  added: i,
  overview:
    id === 'interstellar-still' ? 'A pilot crosses a wormhole in search of a new home for humanity.' : '',
  genres: [],
  width: 1920,
  height: 1080,
  video: 'h264',
  hdr: false,
  bitrate: 8200000,
  container: 'mp4',
  audio: [{ index: 1, language: 'eng', codec: 'aac', channels: 2 }],
  subtitles: ['English', 'Swedish'],
  dismissed: false,
  cover: id,
  sheets: 0,
  issue: '',
}))
const account = { user: { name: 'Sam', admin: true }, prefs: defaultPreferences }

async function openLibrary(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('requestfailed', (r) => errors.push(r.url()))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (path === '/api/session') return route.fulfill({ json: { account, bootstrapRequired: false } })
    if (path === '/api/library')
      return route.fulfill({ json: { items, busy: false, sourceKinds: ['movies', 'series'] } })
    const cover = items.find((m) => path.startsWith('/api/artwork/' + m.cover + '/'))
    if (cover) return route.fulfill({ path: resolve(root, 'mock/public/art', cover.id + '.jpg') })
    if (path === '/' || /^\/[\w.-]+\.(js|css|jpg|woff2)$/.test(path))
      return route.fulfill({ path: resolve(root, 'web/dist', path.slice(1) || 'index.html') })
    return route.abort()
  })
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Continue watching' }).waitFor()
  assert.equal(await page.locator('.watching-card').count(), examples.length)
  return async () => {
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map((image) => image.decode()))
    })
    assert.deepEqual(errors, [])
    return page.screenshot({ animations: 'disabled' })
  }
}

// A second page provides the frame without changing any of Kino's styles or layout.
async function frame(page: Page, name: string, shots: Buffer[]) {
  const { width, height } = page.viewportSize()!
  const gap = shots.length > 1 ? 28 : 52
  const canvas = await browser.newPage({ deviceScaleFactor: scale })
  await canvas.setViewportSize({
    width: width * shots.length + gap * (shots.length + 1),
    height: height + 2 * gap,
  })
  await canvas.setContent(`<style>
    body { margin: 0; }
    main { padding: ${gap}px; display: flex; gap: ${gap}px; border-radius: 36px; overflow: hidden;
      background: radial-gradient(ellipse at 9% 0%, #ffc375, transparent 62%),
                  radial-gradient(ellipse at 96% 100%, #41878e, transparent 56%), #492f40; }
    img { width: ${width}px; border-radius: 22px; box-shadow: 0 12px 30px #130a1b59;
      outline: 1px solid #ffffff2b; outline-offset: -1px; }
    </style><main>${shots.map((shot) => `<img src="data:image/png;base64,${shot.toString('base64')}">`).join('')}</main>`)
  const framed = await canvas.screenshot({ omitBackground: true })
  await new Bun.Image(framed).webp({ quality: 91 }).write(resolve(output, name + '.webp'))
  await canvas.close()
}

const browser = await chromium.launch({ executablePath: process.env.KINO_CHROMIUM })
try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale })
  const capture = await openLibrary(desktop)
  const grid = await desktop.locator('.mosaic-grid').first().boundingBox()
  assert.ok(grid)
  await desktop.setViewportSize({ width: 1440, height: Math.ceil(grid.y + grid.height + 38) })
  await frame(desktop, 'hero', [await capture()])
  const logo = await desktop.locator('header .brand svg').evaluate((svg) => {
    const icon = svg.cloneNode(true) as SVGElement
    icon.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    icon.setAttribute('fill', getComputedStyle(svg).fill)
    icon.removeAttribute('width')
    icon.removeAttribute('height')
    return icon.outerHTML
  })
  await Bun.write(resolve(output, 'kino.svg'), logo + '\n')

  const mobile = await browser.newPage({
    viewport: { width: 414, height: 862 },
    deviceScaleFactor: scale,
    isMobile: true,
    hasTouch: true,
  })
  const phone = await openLibrary(mobile)
  const home = await phone()
  await mobile.locator('.watching-card .mosaic-photo').filter({ hasText: 'Interstellar' }).tap()
  await mobile.getByRole('heading', { name: 'Interstellar' }).waitFor()
  await frame(mobile, 'mobile', [home, await phone()])
} finally {
  await browser.close()
}
