import { expect, type Page } from '@playwright/test'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Media } from '../src/api'
import { checkAutoplay } from './series'
import { checkScanner } from './pwa'

// Run the actual preview bundle as a file, with zero browser cookies, against
// the same server as the signed-in viewer. This exercises the cross-origin API.
export async function checkTV(viewer: Page, origin: string, movie: Media) {
  const browser = viewer.context().browser()!
  const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  const covers: string[] = []
  tv.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/api/tv/artwork/' + movie.cover + '/')) covers.push(req.url())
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
    const intent = { media: movie.id, direct: true, quality: 'Auto', ticket: 'd'.repeat(32) }
    const prepared = await (await post('tv/prepare', intent, credentials.access)).json()
    assert(prepared.accepted && prepared.job && !prepared.url)
    const plan = await (await post('tv/play', intent, credentials.access)).json()
    assert.equal(plan.stream.job, prepared.job)
    assert(plan.url.startsWith('/api/tv/media/'))
    const range = { headers: { Range: 'bytes=0-63' } }
    assert.equal((await tv.request.get(origin + plan.url, range)).status(), 206)
    assert.equal(
      (await tv.request.get(origin + plan.url.replace(/media\/[^/]+/, 'media/invalid'), range)).status(),
      403,
    )
    assert.equal((await post('admin/history', {}, credentials.access)).status(), 401)
    const paused = { id: plan.stream.id, position: 4, paused: true }
    assert((await post('tv/heartbeat', paused, credentials.access)).ok())
    const fromBrowser = (path: string, data: object) =>
      viewer.request.post(api + path, { data, headers: { Origin: origin } })
    const resumed = await (
      await fromBrowser('play', { media: movie.id, quality: 'Auto', direct: true, position: 4, resume: true })
    ).json()
    assert.equal(resumed.stream.playout, plan.stream.playout)
    assert.notEqual(resumed.stream.id, plan.stream.id)
    assert((await (await post('tv/heartbeat', paused, credentials.access)).json()).handedOff)
    assert((await fromBrowser('heartbeat', { id: resumed.stream.id, position: 0, stop: true })).ok())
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
    await expect(tv.locator('script[src="hls.min.js"]')).toHaveCount(0)
    await expect(tv.locator('[inert] .tv-prefs .preview-backdrop')).toHaveCount(1)
    const checkCovers = () => {
      assert(covers.length > 0)
      assert.equal(covers.length, new Set(covers).size, 'Each size should only be downloaded once')
    }
    const homeCover = tv
      .locator('.view .tile:not([inert] *)')
      .filter({ hasText: 'Summer' })
      .first()
      .locator('img')
    await expect(homeCover).toHaveAttribute('src', /^blob:/)
    checkCovers()
    await checkArtworkPressure(tv, movie)
    await checkLargeLibrary(tv, movie)
    await checkShelf(tv, movie)
    await checkAutoplay(tv, movie, true)
    await tv.reload()
    await expect(current).toBeFocused()
    const tabs = tv.locator('.library-tabs')
    await expect(tabs).toHaveCSS('background-color', 'rgb(255, 194, 97)', { pseudo: 'after' })
    await expect(tabs).toHaveCSS('opacity', '1', { pseudo: 'after' })
    await expect(tabs).toHaveCSS('opacity', '0', { pseudo: 'before' })
    await expect(homeCover).toHaveAttribute('src', /^blob:/)
    checkCovers()
    console.log('TV cover reused after app reload and token rotation')
    await key('ArrowDown')
    const home = tv.locator('.view .shelves')
    await expect(home.locator('.tile').first()).toBeFocused()
    await expect(tabs).toHaveCSS('opacity', '0', { pseudo: 'after' })
    await expect(tabs).toHaveCSS('opacity', '1', { pseudo: 'before' })
    await expect(current).toHaveCSS('color', 'rgb(255, 255, 255)')
    const otherRow = home.locator('section').last().locator('.tile').first()
    await expect(otherRow).toHaveCSS('opacity', '0.42')
    await key('ArrowUp')
    await expect(otherRow).toHaveCSS('opacity', '1')
    await key('ArrowRight')
    await expect(current).toHaveText('Movies')
    await expect(current).toHaveCSS('outline-style', 'none')
    await expect(current).toHaveCSS('color', 'rgb(21, 21, 24)')
    await expect(tabs).toHaveCSS('opacity', '1', { pseudo: 'after' })
    await expect(tabs).toHaveCSS('opacity', '0', { pseudo: 'before' })
    const movieTile = tv.locator('.view .tile:not([inert] *)').first()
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
    checkCovers()
    await key('ArrowRight')
    await key('ArrowDown', 'Enter')
    await expect(tv.locator('.episodes button').first()).toBeFocused()
    await expect(tv.locator('.episodes button').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(tv.locator('.episodes button').first()).toHaveCSS('color', 'rgb(250, 250, 250)')
    await expect(tv.locator('.episodes .still img').first()).toHaveJSProperty('naturalWidth', 480)
    await key('Enter')
    await expect(tv.locator('.details h1')).toBeVisible()
    await expect(tv.locator('.details > img')).toHaveJSProperty('naturalWidth', 1280)
    await key('Escape')
    await expect(tv.locator('.episodes button').first()).toBeFocused()
    await key('Escape')
    await expect(tv.locator('.view .tile:not([inert] *)').first()).toBeFocused()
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
    await expect(tv.locator('.library[inert]')).toHaveAttribute('aria-hidden', 'true')
    assert(await tv.evaluate(() => !!document.elementFromPoint(16, 16)?.closest('.details')))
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
    await expect(controls).toHaveAttribute('inert', '')
    await expect(controls).toHaveCSS('opacity', '0')
    await expect(video).toHaveJSProperty('paused', true)
    const from = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await key('ArrowRight')
    await expect(seek).toBeFocused()
    await expect(seek).toHaveAttribute('aria-valuenow', String(Math.floor(from)))
    const changes = await seek.evaluateHandle((el) => {
      const positions: number[] = []
      new MutationObserver(() => positions.push(Number(el.getAttribute('aria-valuenow')))).observe(el, {
        attributeFilter: ['aria-valuenow'],
      })
      return positions
    })
    await key('ArrowRight')
    await expect(controls.locator('output')).toHaveText('+10s')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(from + 10, 0)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(tv.locator('.spinner')).toHaveCount(0)
    assert.deepEqual(await changes.jsonValue(), [Math.floor(from + 10)])
    await key('ArrowUp')
    await expect(controls).toBeHidden()
    await key('ArrowLeft')
    await expect(seek).toBeFocused()
    await expect(seek).toHaveAttribute('aria-valuenow', String(Math.floor(from + 10)))
    await key('ArrowLeft')
    await expect(controls.locator('output')).toHaveText('−10s')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(from, 0)
    await key('ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter')
    await expect(tv.getByRole('heading', { name: 'Playback quality' })).toBeVisible()
    const quality = tv.getByRole('button', { name: 'Quality', exact: true })
    await expect(quality).toHaveAttribute('aria-expanded', 'true')
    const originalVideo = await video.elementHandle()
    await key('Enter')
    await expect(quality).toHaveAttribute('aria-expanded', 'false')
    assert(await originalVideo!.evaluate((el) => el.isConnected), 'Reselecting quality replaced the player')
    await expect(quality).toBeFocused()
    await key('ArrowRight', 'Enter')
    const info = tv.getByRole('button', { name: 'Info' })
    await expect(tv.getByText('Playback info')).toBeVisible()
    const stats = tv.locator('.playback-info')
    const fact = (name: string) =>
      stats
        .locator('dl div')
        .filter({ has: tv.getByText(name, { exact: true }) })
        .locator('dd')
    await expect(fact('Mode')).toHaveText('Direct play')
    await expect(fact('Player')).toHaveText('HTML video')
    await expect(fact('Source')).toHaveText('720p H.264 MP4')
    await expect(fact('Output')).toHaveText('Video unchanged')
    const audio = fact('Audio').locator('.metadata > span')
    await expect(audio).toHaveText(['AAC', '1 ch'])
    const gap = await audio.evaluateAll(
      ([codec, channels]) =>
        (channels.getBoundingClientRect().left - codec.getBoundingClientRect().right) /
        parseFloat(getComputedStyle(codec).fontSize),
    )
    expect(gap).toBeGreaterThan(0.7)
    await expect(fact('TV buffer')).toHaveText(/\d+\.\d s/)
    await expect(fact('Server buffer')).toHaveCount(0)
    await expect(stats.locator('p')).toHaveCount(0)
    await expect(tv.locator('aside button')).toHaveCount(0)
    await expect(info).toBeFocused()
    await key('Enter')
    await expect(info.locator('.info-lock')).toBeVisible()
    await expect(stats.locator('h2 svg')).toBeVisible()
    await expect(stats).toHaveCSS('opacity', '1')
    const top = (await stats.boundingBox())!.y
    await key('ArrowUp', 'ArrowUp')
    await expect(controls).toBeHidden()
    await expect(stats).toBeVisible()
    assert((await stats.boundingBox())!.y > top + 100)
    await key('ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Enter')
    await expect(info).toHaveAttribute('aria-expanded', 'false')
    await expect(stats).toHaveCount(0)
    await key('Enter', 'ArrowUp')
    await expect(seek).toBeFocused()
    await expect(info).toHaveAttribute('aria-expanded', 'false')
    await key('ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter')
    await tv.getByRole('button', { name: '480p 1.5 Mbps', exact: true }).click()
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoHeight), { timeout: 15000 })
      .toBe(480)
    await expect(tv.locator('script[src="hls.min.js"]')).toHaveCount(1)
    await key('ArrowRight', 'Enter')
    await expect(fact('Mode')).toHaveText('Transcode')
    await expect(fact('Output')).toHaveText('480p H.264 1.5 Mbps')
    for (const label of ['Encoder', 'Audio', 'Transcode speed', 'Decode & scale', 'Subtitles'])
      await expect(fact(label)).not.toBeEmpty()
    await expect(fact('Server buffer')).toHaveText(/\d+\.\d s/)
    await expect(fact('Average delivery')).toHaveText(/Mbps/, { timeout: 7500 })
    assert(await stats.evaluate((el) => el.scrollHeight <= el.clientHeight))
    await key('Escape', 'ArrowLeft')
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
    // Keep the library painted but inaccessible under the player. Tizen
    // otherwise rebuilds every thumbnail when the viewer presses Back.
    const library = tv.locator('.tv-browser[inert]')
    await expect(library).toHaveAttribute('aria-hidden', 'true')
    await expect(library).toHaveCSS('visibility', 'visible')
    await expect(library).toHaveCSS('opacity', '0.001')
    await expect(controls).toBeVisible()
    await info.click()
    await key('Enter')
    await expect(stats).toHaveCSS('opacity', '0.84')
    await expect(controls).toBeHidden({ timeout: 8000 })
    await expect(stats).toBeVisible()
    const playingAt = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await key('ArrowRight')
    await expect(seek).toBeFocused()
    await expect(video).toHaveJSProperty('paused', false)
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(playingAt + 0.5)
    assert((await video.evaluate((v: HTMLVideoElement) => v.currentTime)) < playingAt + 5)
    await key('ArrowUp')
    await expect(controls).toBeHidden()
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
    cover: null,
  }))
  const endpoint = '**/api/tv/library'
  await tv.route(endpoint, (route) =>
    route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { items } }),
  )
  // Hold background preparation. Home must paint on its own and an
  // immediate remote press must still open Movies without waiting for idle.
  const busy = await tv.addInitScript(() => {
    window.requestIdleCallback = () => 0
  })
  await tv.reload()
  await busy.dispose()
  await expect(tv.locator('nav [aria-current]')).toBeFocused()
  await expect(tv.locator('.tab-stack > [inert] > *')).toHaveCount(0)
  await tv.keyboard.press('ArrowRight')
  const tiles = tv.locator('.view .tile:not([inert] *)')
  await expect(tiles.first()).toContainText('Movie 0')
  await expect(tiles).toHaveCount(12)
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
  await expect(tv.locator('nav [aria-current]')).toBeFocused()
  await key('ArrowDown', 'ArrowRight', 'ArrowUp')
  await expect(genre).toBeFocused()
  await key('ArrowRight')
  await expect(sort).toBeFocused()
  await key('Enter', 'ArrowUp')
  await expect(tv.getByRole('option', { selected: true })).toHaveText('Recently added')
  await expect(tiles.first()).toContainText('Movie 0')
  await key('Enter')
  await expect(sort).toHaveText('Release year')
  await expect(tiles.first()).toContainText('Movie 19')
  await key('ArrowLeft', 'Enter', 'ArrowDown', 'Escape')
  await expect(genre).toBeFocused()
  await expect(genre).toHaveText('All genres')
  await expect(tv.getByRole('listbox')).toHaveCount(0)
  await key('Enter', 'ArrowUp', 'Enter')
  await expect(genre).toHaveText('Drama')
  await expect(tiles.first()).toContainText('Movie 18')
  await expect(tiles.first().getByRole('img', { name: 'Watched' })).toBeVisible()
  await tiles.nth(11).scrollIntoViewIfNeeded()
  await tiles.nth(12).scrollIntoViewIfNeeded()
  await tiles.nth(12).focus()
  await expect(tiles.nth(12)).toHaveCSS('transform', /^matrix\(1\.035/)
  const offset = await tv.locator('.view').evaluate((el) => el.scrollTop)
  await key('Enter')
  await expect(tv.locator('.details footer')).toContainText('Bitrate')
  await expect(tv.locator('.details footer')).toContainText('Subtitles')
  const covered = tv.locator('.underlay .result-sets > div:not([inert]) .tile')
  await expect(covered.nth(12)).toHaveCSS('visibility', 'visible')
  await expect(covered.nth(12)).toHaveCSS('transform', /^matrix\(1\.035/)
  await expect(covered.nth(11)).toHaveCSS('opacity', '0.42')
  await key('Escape')
  await expect(tiles.nth(12)).toBeFocused()
  assert.equal(await tiles.nth(12).evaluate((el) => el.getAnimations().length), 0)
  assert.equal(await tv.locator('.view').evaluate((el) => el.scrollTop), offset)
  await expect(genre).toHaveText('Drama')
  await expect(sort).toHaveText('Release year')
  // Repeated navigation must keep the actual scroll window in sync with
  // focus, even before a native smooth scroll could have completed.
  for (const direction of ['ArrowDown', 'ArrowUp']) {
    for (let i = 0; i < 4; i++) {
      await key(direction)
      await tv.waitForTimeout(80)
      const visible = await tv.locator('.view .tile:focus').evaluate((el) => {
        const tile = el.getBoundingClientRect()
        const bounds = el.closest('.view')!.getBoundingClientRect()
        return tile.bottom > bounds.top && tile.top < bounds.bottom
      })
      assert(visible, 'focused movie fell outside the visible scroll window')
    }
  }
  await genre.focus()
  await key('ArrowRight', 'ArrowRight', 'Enter')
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
  await tiles.nth(11).scrollIntoViewIfNeeded()
  await tiles.nth(35).scrollIntoViewIfNeeded()
  await tiles.nth(38).click()
  await expect(tv.locator('.details h1')).toHaveText('Movie 38')
  await tv.keyboard.press('Escape')
  await expect(tiles.nth(38)).toBeFocused()
  await expect(tiles.nth(38)).toBeInViewport()
  await tv.keyboard.press('ArrowDown')
  await expect(tiles.nth(39)).toBeFocused()
  await tv.unroute(endpoint)
}

// Exercise the developer remote without connecting to a physical TV.
async function checkRemote(page: Page) {
  const keys: string[] = []
  const directions: string[] = []
  const origin = 'http://remote.test'
  await page.route(origin + '/**', (route) => {
    const { pathname: path, search } = new URL(route.request().url())
    if (path === '/') return route.fulfill({ path: resolve('web/scripts/tv-remote.html') })
    if (path === '/frame') return route.fulfill({ path: resolve('web/src/assets/lake.jpg') })
    if (path === '/key') {
      if (search) directions.push(search)
      if (search !== '?up') keys.push(route.request().postData()!)
    }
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
  await page.keyboard.down('Enter')
  await expect.poll(() => keys.at(-1)).toBe('ContextMenu')
  await page.keyboard.up('Enter')
  assert.equal(keys.length, commands.length * 2 + 1)
  directions.length = 0
  await page.keyboard.down('ArrowLeft')
  await expect.poll(() => directions.length).toBeGreaterThan(1)
  await page.keyboard.up('ArrowLeft')
  await expect.poll(() => directions.at(-1)).toBe('?up')
  assert(directions.slice(0, -1).every((phase) => phase === '?down'))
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
    position: 0,
    updated: n,
    cover: null,
    dismissed: false,
  }))
  const headers = { 'access-control-allow-origin': '*' }
  const endpoint = '**/api/tv/library'
  await tv.route(endpoint, (route) => route.fulfill({ headers, json: { items } }))
  await tv.route(endpoint + '/dismiss', (route) => route.fulfill({ headers, json: {} }))
  await tv.reload()
  const home = tv.locator('.view .shelves')
  const watching = home.locator('.resume-motion button')
  await expect(home).toBeVisible()
  const refresh = () =>
    tv.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'))
      window.dispatchEvent(new Event('pageshow'))
    })
  for (const [i, item] of items.entries()) {
    item.position = 5
    await refresh()
    await expect(watching).toHaveCount(i + 1)
    const added = i === 0 ? home.locator('section').first() : home.locator('.resume-motion').first()
    assert(await added.evaluate((el) => el.getAnimations().length > 0), 'New shelf or card should enter')
  }
  await watching.first().focus()
  items[0].updated = 3
  await refresh()
  await expect(watching.first()).toContainText('Movie 1')
  await expect(watching.last()).toBeFocused()
  assert(
    await home
      .locator('.resume-motion')
      .first()
      .evaluate((el) => el.getAnimations().length > 0),
  )
  for (const count of [1, 0]) {
    await watching.first().click()
    await tv.locator('.details .more-actions').click()
    await tv.getByRole('menuitem', { name: 'Remove from Continue watching' }).click()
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

// Exercise the real preview, including its private IndexedDB store, with a
// series large enough to evict the previous in-memory working set.
async function checkArtworkPressure(tv: Page, movie: Media) {
  const headers = { 'access-control-allow-origin': '*' }
  const endpoint = '**/api/tv/library'
  const asset = '**/api/tv/artwork/cache-*/*.jpg'
  const episodes: Media[] = Array.from({ length: 300 }, (_, i) => ({
    ...movie,
    id: 'cache-' + i,
    source_kind: 'series',
    title: 'Island',
    tmdb: 123,
    season: 1 + Math.floor(i / 30),
    episode: (i % 30) + 1,
    backdrop: null,
    cover: 'cache-' + i,
    position: i === 1 ? 2 : 0,
    watched: false,
  }))
  const items = [
    { ...movie, id: 'cache-home', cover: 'cache-home-first', position: 0, watched: false },
    ...episodes,
  ]
  const home: string[] = []
  let libraryReads = 0,
    failed = false,
    busy = 0,
    peak = 0
  const downloaded = new Set<string>()
  const body = await Bun.file('web/src/assets/lake.jpg').arrayBuffer()
  await tv.route(endpoint, (route) => {
    libraryReads++
    return route.fulfill({ headers, json: { items } })
  })
  await tv.route(endpoint + '/watched', (route) => {
    const change = route.request().postDataJSON()
    for (const item of items) if (change.media.includes(item.id)) item.watched = change.watched
    return route.fulfill({ headers, json: {} })
  })
  await tv.route(asset, async (route) => {
    const url = new URL(route.request().url())
    const id = url.pathname.split('/').at(-2)!
    if (id.startsWith('cache-home-')) home.push(url.pathname.slice('/api/tv/artwork/cache-home-'.length))
    peak = Math.max(peak, ++busy)
    await Bun.sleep(16)
    busy--
    downloaded.add(id)
    if (id === 'cache-1' && !failed) {
      failed = true
      return route.fulfill({ headers, status: 503 })
    }
    return route.fulfill({ headers, contentType: 'image/jpeg', body: Buffer.from(body) })
  })
  await tv.reload()
  const tile = tv.locator('.view .tile:not([inert] *)').first()
  const movieTile = tv.locator('.view .tile[data-id$=cache-home]')
  await expect(movieTile.locator('img')).toHaveAttribute('src', /^blob:/)
  // Wait for both utilities to mount before testing their suspension.
  await expect(tv.locator('.tab-stack > [data-parked]')).toHaveCount(2)
  await expect(tv.locator('.tab-stack .tv-prefs')).toBeHidden()
  await expect(tv.locator('.tab-stack[data-single-grid]')).toHaveCount(1)
  await movieTile.focus()
  await tv.keyboard.down('Enter')
  await expect(tv.getByRole('menuitem', { name: 'Mark as watched' })).toBeVisible()
  // Some remotes repeat OK without setting KeyboardEvent.repeat after focus changes.
  await tv.evaluate(() =>
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
  await tv.keyboard.up('Enter')
  await expect(tv.getByRole('menu')).toBeVisible()
  await tv.keyboard.press('ArrowDown')
  await tv.keyboard.press('Enter')
  await expect(movieTile.locator('.check')).toBeVisible()
  await expect(movieTile).toBeFocused()
  await tv.locator('nav button').filter({ hasText: 'Series' }).click()
  await tile.click()
  const rows = tv.locator('.episodes button')
  await expect(rows.first()).toBeFocused()
  await expect(rows.nth(1).locator('img')).toHaveAttribute('src', /^blob:/)
  assert(failed)
  // Back should only reveal the cached grid, without animating every row again.
  await tv.keyboard.press('Enter')
  await expect(tv.locator('.details h1')).toBeVisible()
  await expect(rows.first()).toHaveCSS('visibility', 'visible')
  await expect(rows.first()).toHaveCSS('transform', /^matrix\(1\.035/)
  await expect(rows.nth(5)).toHaveCSS('opacity', '0.42')
  const surface = tv.locator('.episode-surface')
  await expect(surface).toHaveCSS('opacity', '0.55', { pseudo: 'after' })
  await tv.keyboard.press('Escape')
  await expect(rows.first()).toBeFocused()
  assert.equal(await rows.nth(5).evaluate((el) => el.getAnimations().length), 0)
  await expect(surface).toHaveCSS('transition-property', 'opacity', { pseudo: 'after' })
  await expect(surface).toHaveCSS('opacity', '0', { pseudo: 'after' })
  // Follow the full Series → Home → launcher → Series path. A blob cache
  // hit alone doesn't preserve decoded pixels when the grid is unmounted.
  await tv.keyboard.press('ArrowRight')
  await expect(rows.nth(1)).toBeFocused()
  const firstFive = await rows.locator('img').evaluateAll(async (images: HTMLImageElement[]) => {
    await Promise.all(images.slice(0, 5).map((image) => image.decode()))
    return images.slice(0, 5).map((image) => image.src)
  })
  const originals = await surface.evaluateHandle((el) =>
    Array.from(el.querySelectorAll<HTMLImageElement>('.episodes img')).slice(0, 5),
  )
  await tv.evaluate(() => {
    window.close = () => {
      document.body.dataset.background = 'true'
      window.dispatchEvent(new Event('pagehide'))
    }
  })
  for (let i = 0; i < 3; i++) await tv.keyboard.press('Escape')
  await expect(tv.locator('body')).toHaveAttribute('data-background', 'true')
  await expect(tv.locator('nav [aria-current]')).toHaveText('Home')
  // Keep the library panels ready. The utilities can be restored after
  // the user has stopped switching tabs.
  await expect(tv.locator('.tab-stack > [data-parked]')).toHaveCount(2)
  await expect(tv.locator('.tab-stack > div:nth-child(2)')).toHaveCSS('visibility', 'visible')
  await expect(tv.locator('.tab-stack > div:nth-child(3)')).toHaveCSS('visibility', 'visible')
  await expect(surface).toHaveCSS('visibility', 'hidden')
  await tv.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await tv.keyboard.press('ArrowRight')
  await tv.keyboard.press('ArrowRight')
  await tv.keyboard.press('ArrowDown')
  await tv.keyboard.press('Enter')
  await expect(rows.nth(1)).toBeFocused()
  assert.deepEqual(
    await tv.evaluate(
      (images) =>
        images.map(
          (image, i) =>
            document.querySelectorAll('.view .episodes img')[i] === image && image.complete && image.src,
        ),
      originals,
    ),
    firstFive,
  )
  await originals.dispose()
  // Repeat faster than a native smooth scroll can finish. Stay in the
  // second column through the short last row and the next season header.
  const repeat = async (key: string) => {
    for (let i = 0; i < 10; i++) {
      await tv.keyboard.down(key)
      await tv.waitForTimeout(90)
    }
    await tv.keyboard.up(key)
  }
  await repeat('ArrowDown')
  const deep = surface.locator('[data-id="cache-39"]')
  await expect(deep).toBeFocused()
  await expect(deep).toBeInViewport({ ratio: 0.95 })
  const saved = await surface.evaluate((el) => el.scrollTop)
  await tv.keyboard.press('Enter')
  await expect(tv.locator('.details')).toBeVisible()
  await tv.keyboard.press('Escape')
  await expect(deep).toBeFocused()
  assert.equal(await surface.evaluate((el) => el.scrollTop), saved)
  await repeat('ArrowUp')
  await expect(rows.nth(1)).toBeFocused()
  await expect(rows.nth(1)).toBeInViewport({ ratio: 0.95 })
  assert.equal(await surface.evaluate((el) => el.scrollTop), 0)
  await tv.getByRole('button', { name: 'Season 1 actions', exact: true }).click()
  await tv.getByRole('menuitem', { name: 'Mark season as watched' }).click()
  await expect(tv.locator('.episode-rows h2').first()).toContainText('30 of 30')
  await expect(rows.nth(1).locator('.watch-progress')).toBeVisible()
  assert(!items[31].watched)
  for (let n = 1; n <= 13; n++) {
    await tv.locator('.episode-surface').evaluate((el, n) => (el.scrollTop = 850 * n), n)
    await expect.poll(() => downloaded.size, { intervals: [20, 40, 60] }).toBeGreaterThan(n * 6)
    assert((await rows.count()) < 40)
  }
  assert(peak <= 4, 'Peak concurrent thumbnail requests: ' + peak)
  await tv.keyboard.press('Escape')
  await tv.locator('nav button').filter({ hasText: 'Home' }).click()
  await expect(movieTile.locator('img')).toHaveAttribute('src', /^blob:/)
  // The Home mosaic and Search use different versions of the same cover.
  const cached = ['first/1024.jpg', 'first/480.jpg']
  await expect.poll(() => home).toEqual(cached)
  // Simulate a later cold start where IndexedDB opens after first paint.
  const slow = await tv.addInitScript(() => {
    const now = Date.now
    Date.now = () => now() + 2 * 60 * 60 * 1000
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (...args) => {
      const request = open(...args)
      request.addEventListener('success', (e) => {
        const ready = request.onsuccess
        request.onsuccess = null
        setTimeout(() => ready?.call(request, e), 400)
      })
      return request
    }
  })
  libraryReads = 0
  await tv.reload()
  await expect(movieTile.locator('img')).toHaveAttribute('src', /^blob:/)
  await expect(tv.locator('.tab-stack input[type=search] + section .tile img').first()).toHaveAttribute(
    'src',
    /^blob:/,
  )
  await slow.dispose()
  assert.deepEqual(home, cached)
  assert.equal(libraryReads, 1)
  await tv.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => libraryReads).toBe(2)
  assert.deepEqual(home, cached)
  // A new cover version must bypass the cached image.
  items[0].cover = 'cache-home-second'
  await tv.reload()
  await expect(movieTile.locator('img')).toHaveAttribute('src', /^blob:/)
  assert.deepEqual(home, [...cached, cached[0].replace('first', 'second')])
  await tv.unroute(asset)
  await tv.unroute(endpoint)
  await tv.unroute(endpoint + '/watched')
  console.log('TV bounded cover requests, warm return, retry, long OK and bulk watch actions passed')
}
