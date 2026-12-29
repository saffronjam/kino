import { expect, type Page } from '@playwright/test'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Media } from '../src/api'
import { checkScanner } from './pwa'

// Run the actual preview bundle as a file, with zero browser cookies, against
// the same server as the signed-in viewer. This exercises the cross-origin API.
export async function checkTV(viewer: Page, origin: string, movie: Media) {
  const browser = viewer.context().browser()!
  const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  const covers: string[] = []
  tv.on('request', (req) => {
    const path = new URL(req.url()).pathname
    if (path.endsWith('/cover.jpg')) covers.push(path)
  })
  const errors: string[] = []
  tv.on('pageerror', (e) => errors.push(e.message))
  const api = origin + '/api/'
  const post = (path: string, data: object, access?: string) =>
    tv.request.post(api + path, {
      data,
      headers: { Origin: origin, ...(access ? { Authorization: 'Bearer ' + access } : {}) },
    })
  const approve = (code: string) =>
    viewer.request.post(api + 'pair', { data: { code }, headers: { Origin: origin } })
  const key = async (...keys: string[]) => {
    for (const k of keys) await tv.keyboard.press(k)
  }
  try {
    const { code, device } = await (await post('tv/pair/start', {})).json()
    assert((await (await post('tv/pair/poll', { device })).json()).pending)
    assert((await (await post('tv/pair/poll', { device: code })).json()).expired)
    assert.equal((await post('pair', { code })).status(), 401)
    assert.equal((await approve('invalid')).status(), 400)
    assert.equal((await approve(code)).status(), 200)
    assert.equal((await approve(code)).status(), 400)
    const { refresh, access } = await (await post('tv/pair/poll', { device })).json()
    assert((await (await post('tv/pair/poll', { device })).json()).expired)
    assert.equal((await viewer.request.get(api + 'tv/profile')).status(), 401)
    assert.equal((await post('account', {}, access)).status(), 401)
    assert.equal((await post('admin', {}, access)).status(), 401)
    assert.equal((await post('tv/preferences', { opacity: 60 })).status(), 401)
    for (const invalid of [
      { admin: true },
      { name: 'other' },
      { size: 42 },
      { color: '#abc' },
      { opacity: 101 },
      { position: 4 },
    ])
      assert.equal((await post('tv/preferences', invalid, access)).status(), 400)
    const rotations = await Promise.all([post('tv/refresh', { refresh }), post('tv/refresh', { refresh })])
    assert.deepEqual(rotations.map((r) => r.status()).sort(), [200, 401])
    assert.equal((await post('tv/logout', {}, access)).status(), 401)
    const credentials = await rotations.find((r) => r.ok())!.json()
    const plan = await (
      await post('tv/play', { media: movie.id, direct: true, quality: 'Auto' }, credentials.access)
    ).json()
    assert(plan.url.startsWith('/api/tv/media/'))
    const range = { headers: { Range: 'bytes=0-63' } }
    assert.equal((await tv.request.get(origin + plan.url, range)).status(), 206)
    assert.equal(
      (await tv.request.get(origin + plan.url.replace(/media\/[^/]+/, 'media/invalid'), range)).status(),
      403,
    )
    assert.equal((await post('tv/logout', {}, credentials.access)).status(), 200)
    assert.equal((await tv.request.get(origin + plan.url, range)).status(), 403)
    assert.equal((await post('tv/refresh', { refresh: credentials.refresh })).status(), 401)
    console.log('TV approvals, session isolation, rotation, stream grants and logout passed')

    const endpoint = '**/api/tv/pair/start'
    let requests = 0
    await tv.route(endpoint, (route) => {
      requests++
      return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, json: {} })
    })
    await tv.goto(pathToFileURL(resolve('web/dist-tv-preview/index.html')).href)
    const retry = tv.locator('.tv-retry')
    await expect(retry).toHaveAccessibleName('Try again')
    const bounds = await retry.boundingBox()
    const heading = await tv.locator('.pair h1').boundingBox()
    const original = await retry.elementHandle()
    await key('Enter', 'Enter')
    await expect(retry).toHaveAttribute('aria-busy', 'true')
    await expect(retry.locator('svg').first()).toHaveCSS('animation-name', 'spin')
    await expect(retry).toBeFocused()
    assert.deepEqual(await retry.boundingBox(), bounds)
    await expect(retry).toHaveAccessibleName('Update server')
    assert.deepEqual(await retry.boundingBox(), bounds)
    assert.deepEqual(await tv.locator('.pair h1').boundingBox(), heading)
    assert.equal(requests, 2)
    await expect(retry).toHaveAccessibleName('Try again')
    assert(await original?.evaluate((el) => el.isConnected && el === document.activeElement))
    assert.deepEqual(await retry.boundingBox(), bounds)
    await tv.unroute(endpoint)
    await key('Enter')
    console.log('TV retry retained focus and layout across immediate failures')
    const display = tv.locator('.pair strong')
    await expect(display).toBeVisible()
    await expect(tv.locator('.pair > svg')).toHaveAccessibleName('Scan to pair')
    await expect(tv.locator('.pair svg title')).toHaveCount(0)
    const shown = await display.innerText()
    await checkScanner(viewer, origin, await tv.locator('.pair > svg').screenshot(), shown)
    await viewer.goto(origin + '/#pair/' + shown)
    await expect(viewer.getByLabel('TV code')).toHaveValue(shown)
    await viewer.getByRole('button', { name: 'Approve TV' }).click()
    await expect(viewer.getByText('TV approved', { exact: true })).toBeVisible()
    const current = tv.locator('nav [aria-current]')
    await expect(current).toHaveText('Home', { timeout: 8000 })
    const movieImages = () => covers.filter((path) => path.endsWith(movie.id + '/cover.jpg')).length
    const homeCover = tv.locator('.view .tile').filter({ hasText: 'Summer' }).first().locator('img')
    await expect(homeCover).toHaveAttribute('src', /^blob:/)
    const cold = movieImages()
    assert.equal(cold, 1)
    await checkLargeLibrary(tv, movie)
    await checkShelf(tv, movie)
    await tv.reload()
    await expect(current).toBeFocused()
    await expect(homeCover).toHaveAttribute('src', /^blob:/)
    assert.equal(movieImages(), cold)
    console.log('TV cover reused after app reload and token rotation')
    await key('ArrowDown')
    const home = tv.locator('.view .shelves')
    await expect(home.locator('.tile').first()).toBeFocused()
    const otherRow = home.locator('section').last().locator('.tile').first()
    await expect(otherRow).toHaveCSS('opacity', '0.42')
    await key('ArrowUp')
    await expect(otherRow).toHaveCSS('opacity', '1')
    await key('ArrowRight')
    await expect(current).toHaveText('Movies')
    await expect(current).toHaveCSS('outline-style', 'none')
    await expect(current).toHaveCSS('color', 'rgb(255, 255, 255)')
    const movieTile = tv.locator('.view .tile').first()
    await expect(movieTile).toContainText('Summer')
    const art = movieTile.locator('img')
    await expect(art).toHaveAttribute('src', /^blob:/)
    const url = await art.getAttribute('src')
    const movieCover = await art.elementHandle()
    await key('ArrowRight')
    await expect(current).toHaveText('Series')
    await expect(movieTile).toContainText('Island')
    assert(await movieCover.evaluate((el) => !!el.closest('[inert]')))
    await key('ArrowLeft')
    assert(await art.evaluate((el, prev) => el === prev, movieCover))
    await key('ArrowRight')
    await key('ArrowRight')
    await expect(current).toHaveAccessibleName('Search')
    await expect(current).toBeFocused()
    await expect(current).toHaveText('')
    await expect(current).toHaveCSS('color', 'rgb(255, 194, 97)')
    const searchCover = await art.elementHandle()
    await key('ArrowLeft', 'ArrowRight')
    assert(await art.evaluate((el, prev) => el === prev, searchCover))
    assert(await movieCover.evaluate((el) => el.isConnected))
    await key('ArrowRight')
    await expect(current).toHaveAccessibleName('Account')
    await expect(current).toHaveText('')
    await expect(tv.getByRole('article', { name: 'Preferences' })).toBeVisible()
    const version = tv.locator('.pref-actions > .build-version:first-child')
    await expect(version).toHaveText(process.env.KINO_VERSION || 'local')
    await expect(version).toBeInViewport()
    await expect(version).toHaveCSS('font-family', /monospace/)
    await expect(tv.locator('.tv-prefs h1, .preview-side small')).toHaveCount(0)
    await expect(tv.locator('[data-pref]')).toHaveCount(11)
    assert(await tv.evaluate(() => document.documentElement.scrollHeight === innerHeight))
    await key('ArrowDown', 'Enter', 'ArrowDown')
    await expect(tv.locator('.pref-picker :focus')).toHaveText('Original')
    await key('Escape')
    const preference = (field: string) => tv.locator('[data-pref="' + field + '"]')
    await expect(preference('quality')).toBeFocused()
    await expect(preference('quality')).toHaveText('Auto')
    await key('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowRight')
    await expect(tv.getByRole('slider', { name: 'Background opacity' })).toHaveAttribute(
      'aria-valuenow',
      '61',
    )
    await key('Enter')
    await expect(preference('opacity')).toBeFocused()
    await key('ArrowUp', 'Enter')
    await tv.getByRole('button', { name: 'Gold' }).click()
    await expect(tv.locator('.captions')).toHaveCSS('color', 'rgb(255, 194, 97)')
    await key('ArrowDown', 'ArrowDown', 'ArrowLeft')
    await expect(tv.getByRole('slider', { name: 'Red' })).toHaveAttribute('aria-valuenow', '254')
    await key('Escape')
    await expect(preference('color')).toBeFocused()
    await tv.getByRole('button', { name: 'Bright' }).click()
    await expect(tv.locator('.preview-backdrop')).toHaveAttribute('data-bright', 'true')
    const save = tv.getByRole('button', { name: 'Save preferences' })
    await save.focus()
    await key('ArrowLeft')
    await expect(tv.getByRole('button', { name: 'Reset defaults' })).toBeFocused()
    await key('ArrowRight')
    await expect(save).toBeFocused()
    await key('Enter')
    await expect(tv.locator('.pref-actions .primary')).toHaveText('Saved')
    const { account } = await (await viewer.request.get(api + 'session')).json()
    assert.equal(account.prefs.opacity, 61)
    await tv.locator('nav [aria-label=Search]').click()
    const search = tv.getByRole('searchbox')
    await expect(search).toBeFocused()
    await tv.keyboard.type('Summer')
    await expect(movieTile).toContainText('Summer')
    await key('ArrowUp')
    await expect(current).toBeFocused()
    await key('Enter')
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('Summer')
    await key('ArrowUp', 'ArrowRight')
    await expect(preference('opacity')).toHaveText('61%')
    await key('ArrowLeft', 'ArrowLeft', 'ArrowLeft')
    console.log('TV preference preview, cancel, account sync and persistence passed')
    await expect(current).toHaveText('Movies')
    await expect(art).toHaveAttribute('src', url!)
    assert.equal(movieImages(), cold)
    await key('ArrowRight')
    await key('ArrowDown', 'Enter')
    await expect(tv.locator('.episodes button').first()).toBeFocused()
    await expect(tv.locator('.episodes button').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(tv.locator('.episodes button').first()).toHaveCSS('color', 'rgb(250, 250, 250)')
    await key('Enter')
    await expect(tv.locator('.details h1')).toBeVisible()
    await key('Escape')
    await expect(tv.locator('.episodes button').first()).toBeFocused()
    await key('Escape')
    await expect(tv.locator('.view .tile').first()).toBeFocused()
    await key('ArrowUp', 'ArrowUp')
    await expect(current).toBeFocused()
    await key('ArrowLeft')
    await expect(current).toHaveText('Movies')
    await key('ArrowDown', 'Enter')
    await expect(tv.locator('.details [data-start]')).toBeFocused()
    await expect(tv.locator('.details [data-start]')).toHaveCSS('outline-style', 'none')
    assert.deepEqual(await tv.locator('.details > img').boundingBox(), {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    })
    await expect(tv.locator('header')).toHaveCount(0)
    await key('Enter')
    const video = tv.locator('video')
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime > 0 && !v.paused), { timeout: 10000 })
      .toBe(true)
    await key('Space')
    await expect(video).toHaveJSProperty('paused', true)
    const transport = tv.locator('.transport button')
    await expect(transport).toHaveText(['', '', '', ''])
    assert.deepEqual(await transport.evaluateAll((nodes) => nodes.map((b) => b.ariaLabel)), [
      'Play',
      'Subtitles',
      'Quality',
      'Info',
    ])
    await key('ArrowUp')
    const seek = tv.getByRole('slider', { name: 'Seek' })
    await expect(seek).toBeFocused()
    await expect(seek).toHaveCSS('outline-style', 'none')
    await key('ArrowUp')
    const controls = tv.locator('.controls')
    await expect(controls).toBeHidden()
    await expect(video).toHaveJSProperty('paused', true)
    await key('ArrowUp')
    await expect(seek).toBeFocused()
    const from = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await key('ArrowRight')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(from + 10, 0)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(tv.locator('.spinner')).toHaveCount(0)
    await key('ArrowLeft')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(from, 0)
    await key('ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter')
    await expect(tv.getByText('Playback quality')).toBeVisible()
    const quality = tv.getByRole('button', { name: 'Quality', exact: true })
    await expect(quality).toHaveAttribute('aria-expanded', 'true')
    await key('Escape')
    await expect(quality).toBeFocused()
    await key('ArrowRight', 'Enter')
    const info = tv.getByRole('button', { name: 'Info' })
    await expect(tv.getByText('Playback info')).toBeVisible()
    await expect(tv.locator('aside button')).toHaveCount(0)
    await expect(info).toBeFocused()
    await key('Enter')
    await expect(info).toHaveAttribute('aria-expanded', 'false')
    await key('Enter', 'ArrowUp')
    await expect(seek).toBeFocused()
    await expect(info).toHaveAttribute('aria-expanded', 'false')
    await key('ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter')
    await tv.getByText('480p · 1.5 Mbps').click()
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoHeight), { timeout: 15000 })
      .toBe(480)
    await expect(video).toHaveJSProperty('paused', true)
    await key('Space')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.3)
    await key('ArrowUp', 'ArrowUp')
    await expect(controls).toBeHidden()
    await expect(video).toHaveJSProperty('paused', false)
    await key('Escape')
    await expect(tv.locator('.details [data-start]')).toBeFocused()
    await key('Enter')
    await expect(tv.locator('.player')).toBeVisible()
    await expect(controls).toBeVisible()
    await expect(controls).toBeHidden({ timeout: 8000 })
    await key('ArrowUp')
    await expect(seek).toBeFocused()
    await key('ArrowUp')
    await expect(controls).toBeHidden()
    await key('ArrowDown')
    await expect(transport.first()).toBeFocused()
    await viewer.goto(origin + '/#account')
    const deviceRow = viewer.locator('.line').filter({ hasText: 'Samsung TV' })
    await deviceRow.getByRole('button', { name: 'Rename' }).click()
    await viewer.getByLabel('TV name').fill('Den TV')
    await viewer.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
    const renamed = viewer.locator('.line').filter({ hasText: 'Den TV' })
    await renamed.getByRole('button', { name: 'Disconnect' }).click()
    await viewer
      .getByRole('dialog', { name: 'Disconnect TV?' })
      .getByRole('button', { name: 'Disconnect' })
      .click()
    await expect(renamed).toHaveCount(0)
    await expect(display).toBeVisible({ timeout: 10000 })
    await expect.poll(() => tv.evaluate(async () => (await indexedDB.databases()).length)).toBe(0)
    await checkRemote(tv)
    assert.deepEqual(errors, [])
    console.log(
      'TV QR approval dialog, saved pairing, remote navigation, playback, quality and disconnect passed',
    )
  } finally {
    await tv.close()
  }
}

// Keep the initial grid small, then return to a title beyond the first batch.
async function checkLargeLibrary(tv: Page, movie: Media) {
  const items = Array.from({ length: 300 }, (_, i) => ({
    ...movie,
    id: 'movie-' + i,
    title: 'Movie ' + i,
    added: 300 - i,
    genres: [i % 2 ? 'Action' : 'Drama'],
    year: 2000 + (i % 20),
    watched: i % 2 === 0,
    position: i === 1 ? 5 : 0,
    art: false,
  }))
  const endpoint = '**/api/tv/library'
  await tv.route(endpoint, (route) =>
    route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { items } }),
  )
  await tv.reload()
  await expect(tv.locator('nav [aria-current]')).toBeFocused()
  await tv.keyboard.press('ArrowRight')
  const tiles = tv.locator('.view .tile')
  await expect(tiles.first()).toContainText('Movie 0')
  assert((await tiles.count()) < 40)
  const sort = tv.getByRole('combobox', { name: 'Sort by' })
  const genre = tv.getByRole('combobox', { name: 'Genre' })
  const hideWatched = tv.getByRole('button', { name: 'Hide watched movies' })
  const key = async (...keys: string[]) => {
    for (const k of keys) await tv.keyboard.press(k)
  }
  await key('ArrowRight')
  await expect(tv.locator('.view')).toHaveText('No titles here yet.')
  await expect(tv.getByRole('combobox')).toHaveCount(0)
  await key('ArrowLeft')
  await key('ArrowDown', 'ArrowUp')
  await expect(sort).toBeFocused()
  await key('Enter', 'ArrowUp')
  await expect(tv.getByRole('option', { selected: true })).toHaveText('Recently added')
  await expect(tiles.first()).toContainText('Movie 0')
  await key('Enter')
  await expect(sort).toHaveText('Release year')
  await expect(tiles.first()).toContainText('Movie 19')
  await key('ArrowRight', 'Enter', 'ArrowDown', 'Escape')
  await expect(genre).toBeFocused()
  await expect(genre).toHaveText('All genres')
  await expect(tv.getByRole('listbox')).toHaveCount(0)
  await key('Enter', 'ArrowUp', 'Enter')
  await expect(genre).toHaveText('Drama')
  await expect(tiles.first()).toContainText('Movie 18')
  await key('ArrowRight', 'Enter')
  await expect(hideWatched).toHaveAttribute('aria-pressed', 'true')
  await expect(tiles).toHaveCount(0)
  await key('ArrowUp', 'ArrowDown')
  await expect(hideWatched).toBeFocused()
  await genre.click()
  await tv.getByRole('option', { name: 'All genres' }).click()
  await sort.click()
  await tv.getByRole('option', { name: 'Recently added' }).click()
  await expect(tiles.first()).toContainText('Movie 1')
  await hideWatched.click()
  await expect(tiles.first()).toContainText('Movie 0')
  await tiles.last().scrollIntoViewIfNeeded()
  await tiles.nth(38).click()
  await expect(tv.locator('.details h1')).toHaveText('Movie 38')
  await tv.keyboard.press('Escape')
  await expect(tiles.nth(38)).toBeFocused()
  await expect(tiles.nth(38)).toBeInViewport()
  await tv.keyboard.press('ArrowDown')
  await expect(tiles.nth(42)).toBeFocused()
  await tv.unroute(endpoint)
}

// Exercise the developer remote without connecting to a physical TV.
async function checkRemote(page: Page) {
  const keys: string[] = []
  const origin = 'http://remote.test'
  await page.route(origin + '/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ path: resolve('web/scripts/tv-remote.html') })
    if (path === '/frame') return route.fulfill({ path: resolve('web/src/assets/lake.jpg') })
    if (path === '/key') keys.push(route.request().postData()!)
    return route.fulfill({ status: 204 })
  })
  await page.goto(origin)
  await expect(page.locator('output')).toHaveText('Live')
  const commands = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'MediaPlayPause']
  for (const name of commands) {
    const button = page.locator('[data-key="' + name + '"]')
    await button.click()
    await expect(button).toHaveAttribute('data-lit', '')
  }
  for (const name of commands) await page.keyboard.press(name === 'MediaPlayPause' ? 'Space' : name)
  await expect.poll(() => keys).toEqual([...commands, ...commands])
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 840 })
    const screen = (await page.locator('#screen').boundingBox())!
    const pad = (await page.locator('.pad').boundingBox())!
    assert(Math.abs(screen.width / screen.height - 16 / 9) < 0.02)
    assert(width > 1000 ? pad.x > screen.x + screen.width : pad.y > screen.y + screen.height)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  }
  console.log('Virtual remote clicks, keys, feedback and responsive layout passed')
}

async function checkShelf(tv: Page, movie: Media) {
  const items = [1, 2].map((n) => ({
    ...movie,
    id: 'shelf-' + n,
    title: 'Movie ' + n,
    position: 5,
    updated: n,
    art: false,
    dismissed: false,
  }))
  const headers = { 'access-control-allow-origin': '*' }
  const endpoint = '**/api/tv/library'
  await tv.route(endpoint, (route) => route.fulfill({ headers, json: { items } }))
  await tv.route(endpoint + '/dismiss', (route) => route.fulfill({ headers, json: {} }))
  await tv.reload()
  const home = tv.locator('.view .shelves')
  const watching = home.locator('.resume-motion button')
  await expect(watching).toHaveCount(2)
  for (const count of [1, 0]) {
    await watching.first().click()
    await tv.getByRole('button', { name: 'Remove from Continue watching' }).click()
    await expect(home).toBeVisible()
    await expect(watching).toHaveCount(count)
    const target = count ? home.locator('.resume-motion') : home.locator('section')
    assert(
      await target.evaluate((el) =>
        el.getAnimations().some((a) => a.effect?.getTiming().easing?.startsWith('cubic-bezier')),
      ),
    )
    await expect(home.locator('.tile').first()).toBeFocused()
  }
  await tv.unroute(endpoint)
  await tv.unroute(endpoint + '/dismiss')
}
