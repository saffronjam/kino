import { expect, type Page } from '@playwright/test'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Media } from '../src/api'

// Run the actual preview bundle as a file, with zero browser cookies, against
// the same server as the signed-in viewer. This exercises the cross-origin API.
export async function checkTV(viewer: Page, origin: string, movie: Media) {
  const browser = viewer.context().browser()!
  const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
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
    const shown = await display.innerText()
    await viewer.goto(origin + '/#pair/' + shown)
    await expect(viewer.getByLabel('TV code')).toHaveValue(shown)
    await viewer.getByRole('button', { name: 'Approve TV' }).click()
    await expect(viewer.getByText('TV approved', { exact: true })).toBeVisible()
    const current = tv.locator('nav [aria-current]')
    await expect(current).toHaveText('Home', { timeout: 8000 })
    await tv.reload()
    await expect(current).toBeFocused()
    await key('ArrowRight')
    await expect(current).toHaveText('Movies')
    await expect(tv.locator('.tile').first()).toContainText('Summer')
    await key('ArrowRight')
    await expect(current).toHaveText('Series')
    await expect(tv.locator('.tile').first()).toContainText('Island')
    await key('ArrowDown', 'Enter')
    await expect(tv.locator('.episodes button').first()).toBeFocused()
    await key('Enter')
    await expect(tv.locator('.details h1')).toBeVisible()
    await key('Escape')
    await expect(tv.locator('.episodes button').first()).toBeFocused()
    await key('Escape')
    await expect(tv.locator('.tile').first()).toBeFocused()
    await key('ArrowUp', 'ArrowUp')
    await expect(current).toBeFocused()
    await key('ArrowLeft')
    await expect(current).toHaveText('Movies')
    await key('ArrowDown', 'Enter')
    await expect(tv.locator('.details [data-start]')).toBeFocused()
    await key('Enter')
    const video = tv.locator('video')
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime > 0 && !v.paused), { timeout: 10000 })
      .toBe(true)
    await key('Space')
    await expect(video).toHaveJSProperty('paused', true)
    const from = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await key('ArrowUp', 'ArrowRight')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(from + 10, 0)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(tv.locator('.spinner')).toHaveCount(0)
    await key('ArrowLeft')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(from, 0)
    await key('ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter')
    await expect(tv.getByText('Playback quality')).toBeVisible()
    await tv.getByText('480p · 1.5 Mbps').click()
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoHeight), { timeout: 15000 })
      .toBe(480)
    await expect(video).toHaveJSProperty('paused', true)
    await key('Space')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.3)
    await viewer.goto(origin + '/#account')
    const deviceRow = viewer.locator('.line').filter({ hasText: 'Samsung TV' })
    await deviceRow.getByRole('button', { name: 'Rename' }).click()
    await viewer.getByLabel('TV name').fill('Den TV')
    await viewer.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
    const renamed = viewer.locator('.line').filter({ hasText: 'Den TV' })
    await renamed.getByRole('button', { name: 'Disconnect' }).click()
    await viewer.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click()
    await expect(renamed).toHaveCount(0)
    await expect(display).toBeVisible({ timeout: 10000 })
    assert.deepEqual(errors, [])
    console.log(
      'TV QR approval page, saved pairing, remote navigation, playback, quality and disconnect passed',
    )
  } finally {
    await tv.close()
  }
}
