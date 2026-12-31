import { checkArtwork, checkInstall } from './pwa'
import { checkSources, setupSources } from './sources'
import { checkTV } from './tv'
import { checkLibraryReturn, checkSeries } from './series'
import { checkLoading } from './loading'
import { chromium, expect, type Page } from '@playwright/test'
import { readFileSync, statSync, unlinkSync } from 'node:fs'
import type { Media, Stream } from '../src/api'
import { strict as assert } from 'node:assert'
const work = process.argv[2]
const url = process.env.KINO_ORIGIN!
const browser = await chromium.launch({ executablePath: process.env.KINO_CHROMIUM })
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
page.setDefaultTimeout(10000)
async function passkeyDevice(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
}
await passkeyDevice(page)
const errors: string[] = []
page.on('dialog', async (dialog) => {
  errors.push('Unexpected browser ' + dialog.type())
  await dialog.dismiss()
})
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (m) => {
  if (m.type() === 'error') console.log(m.text().replace(/#\w+\/[\w-]+/g, '#redacted'))
})
const btn = (name: string) => page.getByRole('button', { name, exact: true })
const modal = page.getByRole('dialog')
async function request(path: string, body: object, expected = 200) {
  const result = await page.request.post(url + '/api/' + path, { headers: { Origin: url }, data: body })
  assert.equal(result.status(), expected, path + ' ' + result.status())
  return result.json()
}
const admin = (action = '', id = '', value?: unknown) => request('admin', { action, id, value })

// Capture writes inside the test without changing the desktop clipboard.
const clipboard: string[] = []
await page.exposeFunction('recordCopy', (value: string) => clipboard.push(value))
async function mockClipboard(mode: 'ok' | 'blocked' | 'missing') {
  await page.evaluate((mode) => {
    const writeText =
      mode === 'ok'
        ? Reflect.get(window, 'recordCopy')
        : async () => {
            throw new DOMException('Clipboard blocked', 'NotAllowedError')
          }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: mode === 'missing' ? undefined : { writeText },
    })
  }, mode)
}

async function privateLinks() {
  // Serve the same bundle on an intercepted HTTPS origin with disposable credentials.
  const origin = 'https://kino.test'
  const session = await (await page.request.get(url + '/api/session')).json()
  const data = await admin()
  const link = origin + '/#invite/example'
  const token = 'example-worker-token'
  let selected: number | undefined
  const sessionGate = Promise.withResolvers<void>()
  const matchesGate = Promise.withResolvers<void>()
  let searches = 0
  let numbering: unknown
  await page.route(origin + '/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/api/admin') {
      const { action } = req.postDataJSON()
      if (action === 'matches') {
        searches++
        await matchesGate.promise
        return route.fulfill({
          json: [
            { id: 11, title: 'Summer', year: 2026, runtime: 7 },
            { id: 22, title: 'Summer', year: 2026, runtime: 110 },
          ],
        })
      }
      if (action === 'episode-options')
        return route.fulfill({
          json: {
            series: 42,
            count: 8,
            choices: [
              { mode: 'Season-relative', season: 2, number: 4, title: 'The road home' },
              { mode: 'Absolute', season: 1, number: 4, title: 'Cold water' },
            ],
          },
        })
      if (action === 'numbering') {
        numbering = req.postDataJSON().value
        data.review = []
        data.rules = [['rule', 'Island', 'Series', 'Absolute', true]]
      }
      if (action === 'reset-numbering') data.rules = []
      if (action === 'resolve') {
        selected = req.postDataJSON().tmdb
        data.review = []
      }
      return route.fulfill({
        json: action === 'invite' ? { link } : action === 'worker' ? { link: token } : data,
      })
    }
    if (path === '/api/session') {
      await sessionGate.promise
      return route.fulfill({ json: session })
    }
    if (path === '/api/events') return route.fulfill({ status: 204 })
    if (path === '/api/library') return route.fulfill({ json: { items: [], busy: false } })
    return route.fulfill({ response: await page.request.get(url + path) })
  })
  await page.goto(origin + '/#admin/users')
  const loading = page.getByRole('status', { name: 'Loading' })
  await expect(loading).toBeVisible()
  await expect(loading.locator('svg')).toHaveCount(0, { timeout: 100 })
  const viewport = page.viewportSize()!
  assert.deepEqual(await loading.boundingBox(), { x: 0, y: 0, ...viewport })
  await expect(loading.locator('svg')).toBeVisible()
  const spin = (await loading.locator('svg').boundingBox())!
  assert(Math.abs(spin.x + spin.width / 2 - viewport.width / 2) < 1)
  assert(Math.abs(spin.y + spin.height / 2 - viewport.height / 2) < 1)
  sessionGate.resolve()
  await expect(loading).toBeHidden()
  await mockClipboard('ok')
  for (const [button, copy, value] of [
    ['Create invite', 'Copy URL', link],
    ['Add new worker', 'Copy token', token],
  ]) {
    await btn(button).click()
    if (button === 'Create invite') await btn('Create link').click()
    await expect(modal).toHaveCSS('animation-name', 'open-dialog')
    await expect(modal.getByRole('button', { name: copy })).toBeVisible()
    assert(!(await modal.innerHTML()).includes(value))
    await btn(copy).click()
    await expect(btn('Copied')).toBeVisible()
    assert.equal(clipboard.pop(), value)
    await btn('Close').click()
    await expect(modal).toHaveCount(0)
    await page.goto(origin + '/#admin/workers')
  }
  await mockClipboard('missing')
  await btn('Add new worker').click()
  await expect(modal.getByLabel('Copy token manually')).toHaveValue(token)
  await expect(btn('Copy token')).toHaveCount(0)
  await btn('Close').click()
  await mockClipboard('blocked')
  await page.goto(origin + '/#admin/users')
  await btn('Create invite').click()
  await btn('Create link').click()
  await expect(btn('Copy URL')).toBeVisible()
  assert(!(await modal.innerHTML()).includes(link))
  await btn('Copy URL').click()
  await expect(modal.getByLabel('Copy URL manually')).toHaveValue(link)
  await expect(btn('Copy URL')).toHaveCount(0)
  await btn('Close').click()
  for (const section of ['Movies', 'Series']) {
    await page.goto(origin + '/#' + section.toLowerCase())
    await expect(page.locator('.view-head h1')).toHaveText(section)
    await expect(page.locator('.empty')).toBeVisible()
    await expect(page.getByRole('combobox')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Hide watched movies' })).toHaveCount(0)
  }
  await btn('Profile').hover()
  await expect(btn('Profile')).toHaveCSS('padding-right', '12px')
  await btn('Profile').click()
  await page.keyboard.press('Shift')
  await expect(btn('Profile')).toBeFocused()
  await expect(btn('Profile')).toHaveCSS('outline-style', 'none')
  await btn('Preferences').click()
  await expect(modal.locator('.preview-side small')).toHaveCount(0)
  const scene = page.locator('.preview-backdrop')
  await expect(scene.locator('img')).toHaveCount(0)
  await expect(scene).toHaveCSS('background-image', /lake.*jpg/)
  const dark = await scene.screenshot({ animations: 'disabled' })
  await btn('Bright').click()
  const bright = await scene.screenshot({ animations: 'disabled' })
  assert(!dark.equals(bright))
  if (process.env.KINO_SCREENSHOT)
    await page.screenshot({ path: work + '/../kino-preview.jpg', animations: 'disabled' })
  await btn('Cancel').click()
  data.integrations.TMDB_TOKEN.set = true
  const info = { title: 'Summer', year: 2026, episode: null, duration: 6600, issue: 'Several TMDB matches' }
  data.review = [['example', 'Summer.2026.mp4', JSON.stringify(info), true]]
  await page.goto(origin + '/#admin/review')
  await expect.poll(() => searches).toBe(1)
  await btn('Identify').click()
  await expect(modal).toHaveAccessibleName('Identify movie')
  await expect(btn('Search TMDB')).toHaveAttribute('aria-busy', 'true')
  const feedback = modal.locator('.match-feedback')
  const before = (await modal.boundingBox())!.height
  matchesGate.resolve()
  await expect(modal.locator('.match-results button')).toHaveCount(2)
  const opening = () => feedback.evaluate((el) => el.getAnimations().length)
  await expect.poll(opening).toBe(1)
  await expect.poll(opening).toBe(0)
  assert((await modal.boundingBox())!.height > before)
  await page.keyboard.press('Escape')
  await btn('Identify').click()
  assert.equal(await modal.locator('.match-results button').count(), 2)
  assert.equal(await opening(), 0)
  assert.equal(searches, 1)
  await modal.getByRole('button', { name: /110 min/ }).click()
  await expect(page.getByText('No files need review')).toBeVisible()
  assert.equal(selected, 22)
  data.review = [
    [
      'series',
      'Series/Season 2/Island - 004.mkv',
      JSON.stringify({
        title: 'Island',
        source_kind: 'series',
        tmdb: 42,
        season: 2,
        episode: 4,
        duration: 1800,
        issue: 'Check episode numbering',
      }),
      true,
    ],
  ]
  await page.reload()
  await btn('Identify').click()
  await expect(modal).toHaveAccessibleName('Episode numbering')
  await expect(btn('Apply to this file')).toBeDisabled()
  await modal.getByRole('button', { name: /Cold water/ }).click()
  await expect(btn('Apply to this file')).toBeEnabled()
  await modal.getByRole('switch', { name: 'Entire series' }).click()
  await btn('Apply to series').click()
  await expect(page.getByText('No files need review')).toBeVisible()
  assert.deepEqual(numbering, { series: 42, count: 8, mode: 'Absolute', all: true })
  await btn('Numbering rules').click()
  await btn('Reset to automatic').click()
  await expect(modal.getByText('All files use automatic numbering')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto(url)
  await page.unroute(origin + '/**')
  console.log('HTTPS invite and token copy, missing clipboard and denied writes passed')
}
async function checkIntegrations() {
  await page.goto(url + '/#admin/integrations')
  const tmdb = page.getByRole('region', { name: 'TMDB' })
  const service = page.getByRole('region', { name: 'OpenSubtitles' })
  await expect(tmdb.locator('.integration-name .status-chip')).toHaveText('Not configured')
  await expect(btn('Test')).toHaveCount(0)
  await tmdb.getByRole('button', { name: 'Configure' }).click()
  await expect(tmdb.getByText('Managed by environment')).toBeVisible()
  await expect(tmdb.locator('input')).toHaveCount(0)
  await tmdb.getByRole('button', { name: 'Close' }).click()
  await service.getByRole('button', { name: 'Configure' }).click()
  const field = service.getByLabel('OPENSUBTITLES_API_KEY')
  await field.fill('disposable-test-key')
  await service.getByRole('button', { name: 'Save' }).first().click()
  await expect(field).toHaveValue('')
  await expect(service.locator('.status-chip')).toHaveText('Configured')
  await service.getByRole('button', { name: 'Close' }).click()
  const test = service.getByRole('button').first()
  await expect(test).toHaveAccessibleName('Test')
  await page.setViewportSize({ width: 660, height: 830 })
  for (const button of await service.locator('.service-actions button').all()) {
    const offset = await button.evaluate((el) => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
      const range = new Range()
      range.selectNodeContents(text)
      const box = range.getBoundingClientRect()
      const svg = el.querySelector('svg')!.getBoundingClientRect()
      return Math.abs(box.y + box.height / 2 - svg.y - svg.height / 2)
    })
    expect(offset).toBeLessThan(0.6)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await expect(page.locator('.integration-mark')).toHaveCount(3)
  for (const mark of await page.locator('.integration-mark').all()) {
    await expect(mark).toHaveCSS('background-image', /svg/)
  }
  const color = await test.evaluate((el) => getComputedStyle(el).color)
  const rowHeight = await service.evaluate((el) => el.getBoundingClientRect().height)
  await service.evaluate((el) => {
    const observer = new ResizeObserver(
      () =>
        (el.dataset.maxHeight = String(
          Math.max(Number(el.dataset.maxHeight || 0), el.getBoundingClientRect().height),
        )),
    )
    observer.observe(el)
    setTimeout(() => observer.disconnect(), 2000)
  })
  // Keep the disposable key local and exercise both provider responses.
  let reject = true
  await page.route('**/api/admin', (route) => {
    if (route.request().postDataJSON().action !== 'test') return route.continue()
    return reject
      ? route.fulfill({ status: 400, json: { error: 'Provider rejected the API key' } })
      : route.fulfill({ json: {} })
  })
  await test.click()
  await expect(test).toHaveAccessibleName('Testing')
  await expect(test.locator('svg')).toHaveCSS('animation-name', 'spin')
  await page.waitForTimeout(800)
  await expect(test).toHaveAccessibleName('Testing', { timeout: 100 })
  await expect(test).toHaveAccessibleName('Provider rejected the API key')
  await expect(test.locator('svg')).toHaveCSS('color', 'rgb(255, 137, 132)')
  await expect(test).toHaveCSS('color', color)
  await page.waitForTimeout(300)
  assert.equal(
    Number(await service.getAttribute('data-max-height')),
    rowHeight,
    'Inline test feedback shifted the next card',
  )
  if (process.env.KINO_SCREENSHOT)
    await page.screenshot({ path: work + '/../kino-integrations.jpg', animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  if (process.env.KINO_SCREENSHOT)
    await page.screenshot({ path: work + '/../kino-integrations-mobile.jpg', animations: 'disabled' })
  await page.setViewportSize({ width: 1440, height: 940 })
  await expect(test).toHaveAccessibleName('Test')
  reject = false
  await test.click()
  await expect(test).toHaveAccessibleName('Connected')
  await expect(test.locator('svg')).toHaveCSS('color', 'rgb(120, 219, 176)')
  await expect(test).toHaveCSS('color', color)
  await expect(test).toHaveAccessibleName('Test')
  await page.unroute('**/api/admin')
  await service.getByRole('button', { name: 'Configure' }).click()
  await service.getByRole('button', { name: 'Clear' }).click()
  await expect(service.locator('.status-chip')).toHaveText('Not configured')
  await expect(btn('Test')).toHaveCount(0)
  console.log('Integration field locks, save, clear and inline test feedback passed')
}
async function until(test: () => Promise<boolean>, why: string) {
  for (let i = 0; i < 80; i++) {
    if (await test()) return
    await page.waitForTimeout(300)
  }
  throw Error(why)
}
try {
  const invite = readFileSync(work + '/url', 'utf8').trim()
  await page.goto(url)
  const signIn = btn('Sign in with passkey')
  const submit = page.locator('.signin button[type=submit]')
  await expect(page.getByRole('heading', { name: 'Bootstrap required' })).toBeVisible()
  await expect(signIn).toHaveCount(0)
  await expect(page.locator('code')).toHaveText('just bootstrap')
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-setup.jpg' })
  await btn('Docker').click()
  await expect(page.locator('code')).toHaveText('docker exec kino-server kino-server bootstrap')
  await btn('Kubernetes').click()
  await expect(page.locator('code')).toHaveText(
    'kubectl -n kino exec deploy/kino-server -- kino-server bootstrap',
  )
  await request('start', { login: true }, 400)
  console.log('Bootstrap instructions and first-run guard passed')
  const bootstrapToken = invite.split('/').pop()
  assert.equal((await request('link', { kind: 'recover', token: bootstrapToken })).remaining, 0)
  assert((await request('link', { kind: 'bootstrap', token: bootstrapToken })).remaining > 0)
  for (const kind of ['bootstrap', 'recover', 'invite']) {
    await page.goto(url + '/#' + kind + '/invalid')
    await expect(page.getByRole('heading', { name: 'Link expired or already used' })).toBeVisible()
    await expect(btn('Create passkey')).toHaveCount(0)
    await expect(page.getByLabel('Username')).toHaveCount(0)
  }
  await page.goto(invite)
  await page.getByLabel('Username').fill('emil')
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 940 })
    const controls = await page.locator('.signin input,.signin button').evaluateAll((elements) =>
      elements.map((el) => {
        const { x, width, height } = el.getBoundingClientRect()
        return { x, width, height, radius: getComputedStyle(el).borderRadius }
      }),
    )
    assert.deepEqual(controls[0], controls[1])
  }
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-register.jpg' })
  await btn('Create passkey').click()
  await expect(btn('Profile')).toBeVisible()
  await request('start', { token: bootstrapToken, name: 'other' }, 400)
  await page.goto(invite)
  await expect(page.getByRole('heading', { name: 'Link expired or already used' })).toBeVisible()
  await expect(page.getByLabel('Username')).toHaveCount(0)
  await page.getByRole('link', { name: 'Back to Kino' }).click()
  assert.equal(
    (
      await page.request.post(url + '/api/admin', { headers: { Origin: 'https://other.invalid' }, data: {} })
    ).status(),
    403,
  )
  console.log('Bootstrap, invitation reuse and origin checks passed')
  await setupSources(page, url, work)
  await checkArtwork(page, url)
  await page.goto(url + '/#home')
  await btn('Profile').click()
  await btn('Sign out').click()
  await expect(btn('Sign in with passkey')).toBeVisible()
  assert(!(await page.context().cookies(url)).some((c) => c.name === 'kino'))
  await btn('Sign in with passkey').click()
  await expect(btn('Profile')).toBeVisible()
  await expect(page.locator('main').getByText('Summer', { exact: true })).toBeVisible()
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-library.jpg' })
  await btn('Search').click()
  const query = modal.getByRole('combobox')
  await expect(query).toBeFocused()
  await expect(modal).toHaveCSS('animation-name', 'open-dialog')
  await expect(modal.locator('.search-results')).toBeHidden()
  await query.click()
  const searchClose = modal.getByRole('button', { name: 'Close' })
  await searchClose.hover()
  await expect(searchClose).toHaveCSS('color', 'rgb(255, 255, 255)')
  await page.mouse.click(10, 10)
  await expect(modal).toHaveCount(0)
  await expect(btn('Search')).toBeFocused()
  await btn('Search').click()
  await expect(query).toBeFocused()
  await query.fill('s')
  const options = modal.getByRole('option')
  await expect(options).toHaveCount(2)
  await query.press('ArrowDown')
  await expect(options.first()).toHaveAttribute('aria-selected', 'true')
  await query.press('ArrowUp')
  await expect(options.last()).toHaveAttribute('aria-selected', 'true')
  await expect(query).toHaveAttribute('aria-activedescendant', (await options.last().getAttribute('id'))!)
  await expect(query).toBeFocused()
  await query.fill('No results expected')
  await query.press('Enter')
  await expect(modal.locator('.search-results')).toBeHidden()
  await query.fill('Summer')
  await query.press('ArrowDown')
  await query.press('Shift+F10')
  await expect(modal.getByRole('menuitem', { name: 'Mark as watched' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(query).toBeFocused()
  await query.press('Enter')
  await expect(modal).toHaveCount(0)
  await expect(page.locator('.feature h1')).toHaveText('Summer')
  await expect(page.locator('header')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  assert(
    await page.locator('header').evaluate((header) => {
      const shade = getComputedStyle(header, '::before')
      return (
        shade.backgroundImage.includes('linear-gradient') && parseFloat(shade.height) > header.clientHeight
      )
    }),
  )
  await expect(page.locator('.feature .meta')).not.toContainText('720p')
  const facts = page.locator('.movie-data')
  await expect(facts).toContainText('1280 × 720 H.264 MP4')
  await expect(facts).toContainText('AAC 1 ch')
  await expect(facts).toContainText('Swe')
  for (const [width, height] of [
    [1920, 995],
    [1280, 720],
    [1024, 600],
  ]) {
    await page.setViewportSize({ width, height })
    assert(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight))
    const box = (await facts.boundingBox())!
    assert(box.y + box.height <= height)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await btn('Search').click()
  await expect(modal).toHaveCSS('animation-name', 'none')
  await expect(query).toHaveValue('')
  await query.press('Escape')
  await expect(btn('Search')).toBeFocused()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await btn('Profile').click()
  const version = page.locator('.profile-menu button:last-of-type + .build-version')
  await expect(version).toHaveText(process.env.KINO_VERSION || 'local')
  await expect(version).toHaveCSS('text-align', 'center')
  await expect(version).toHaveCSS('font-family', /monospace/)
  const iconPositions = await page
    .locator('.profile-link svg')
    .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().x))
  assert.equal(new Set(iconPositions).size, 1)
  await btn('Preferences').click()
  await expect(modal).toHaveCSS('animation-name', 'open-dialog')
  await expect(page.locator('.preview-backdrop img')).toBeVisible()
  await expect(page.locator('.pref-field .choice').first()).toHaveCSS('border-radius', '999px')
  await expect(btn('Bright')).toHaveCSS('border-radius', '999px')
  await expect(page.locator('input[type=color]')).toHaveCount(0)
  const captions = page.locator('.preview-still .captions')
  const textColor = btn('Text color')
  await textColor.click()
  const palette = page.getByRole('dialog', { name: 'Text color picker' })
  await palette.getByRole('button', { name: 'Gold' }).click()
  await expect(captions).toHaveCSS('color', 'rgb(255, 194, 97)')
  await palette.getByRole('slider', { name: 'Hue' }).press('ArrowRight')
  await expect(captions).not.toHaveCSS('color', 'rgb(255, 194, 97)')
  await palette.getByLabel('Hex color').fill('#ccddff')
  await expect(captions).toHaveCSS('color', 'rgb(204, 221, 255)')
  await page.keyboard.press('Escape')
  await expect(textColor).toBeFocused()
  await expect(palette).toBeHidden()
  await page.setViewportSize({ width: 390, height: 844 })
  await btn('Background').click()
  const background = page.getByRole('dialog', { name: 'Background picker' })
  await background.getByLabel('Hex color').fill('123')
  await background.getByRole('button', { name: 'Done' }).click()
  await expect(captions.locator('span').first()).toHaveCSS('background-color', 'rgba(17, 34, 51, 0.6)')
  await btn('Background').click()
  await expect(background.getByRole('slider', { name: 'Hue' })).toBeVisible()
  const preview = (await page.locator('.preview-still').boundingBox())!
  const picker = (await background.boundingBox())!
  assert(picker.x >= 0 && picker.x + picker.width <= 390 && picker.y + picker.height <= 844)
  assert(picker.y >= preview.y + preview.height)
  await page.locator('.preview-still').click()
  await expect(background).toBeHidden()
  for (const name of ['Reset defaults', 'Save preferences']) {
    await expect(btn(name).locator('svg')).toBeVisible()
    await expect(btn(name).locator('span')).toBeHidden()
    await expect(btn(name)).toHaveCSS('width', '44px')
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await expect(btn('Save preferences').locator('span')).toBeVisible()
  await expect(btn('Reset defaults').locator('span')).toBeVisible()
  const saved = page.waitForResponse(url + '/api/account')
  await btn('Save preferences').click()
  assert((await saved).ok())
  const { account: updated } = await (await page.request.get(url + '/api/session')).json()
  assert.equal(updated.prefs.color, '#ccddff')
  assert.equal(updated.prefs.background, '#112233')
  console.log('Subtitle color presets, keyboard, mobile preview and saved colors passed')
  const moviePage = page.url()
  await btn('Profile').click()
  await btn('Account').click()
  await expect(modal).toHaveAccessibleName('Account')
  await expect(page).toHaveURL(moviePage)
  await expect(modal.getByRole('link', { name: 'Library' })).toHaveCount(0)
  await btn('Connect a TV').click()
  await expect(modal.getByLabel('TV code')).toBeFocused()
  await expect(btn('Approve TV')).toBeDisabled()
  await btn('Cancel').click()
  await expect(btn('Connect a TV')).toBeFocused()
  await btn('Rename').first().click()
  await expect(modal.getByLabel('Username')).toHaveValue('emil')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveAccessibleName('Account')
  await expect(btn('Rename').first()).toBeFocused()
  await btn('Rename').last().click()
  await modal.getByLabel('Passkey name').fill('Test passkey')
  await btn('Save').click()
  await expect(page.getByText('Test passkey')).toBeVisible()
  await btn('Close').click()
  await expect(btn('Profile')).toBeFocused()
  await expect(page).toHaveURL(moviePage)
  await privateLinks()
  await checkLoading(browser, url)
  await checkInstall(browser, url)
  await checkIntegrations()
  await page.goto(url + '/#admin/jobs')
  const scan = btn('Scan entire library')
  const refresh = btn('Refresh metadata and previews')
  const scanIcon = scan.locator('.lucide-scan-search')
  const spinner = scan.locator('.lucide-loader-circle')
  await expect(scan).toBeEnabled()
  const jobs = page.getByRole('link', { name: 'Library jobs' })
  await jobs.click()
  await page.keyboard.press('Shift')
  await expect(jobs).toBeFocused()
  await expect(jobs).toHaveCSS('outline-style', 'none')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Review queue' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(jobs).toBeFocused()
  await expect(jobs).toHaveCSS('outline-style', 'solid')
  const library = async (): Promise<{ items: Media[]; busy: boolean }> =>
    (await page.request.get(url + '/api/library')).json()
  const versions = async () => (await library()).items.map((m) => m.cover)
  const firstCover = (await library()).items[0]
  const key = firstCover.cover!
  assert.match(key, /^[a-f0-9]{64}$/)
  const coverDir = work + '/server/artwork/' + key.slice(0, 2) + '/' + key
  const imageURL = '/api/artwork/' + key + '/'
  const coverSize = async (width?: number) =>
    page.evaluate(
      async (url) => {
        const img = new Image()
        img.src = url
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      },
      imageURL + (width || 'original') + '.jpg',
    )
  assert.deepEqual(await coverSize(), [1280, 720])
  for (const width of [480, 768, 1024]) {
    assert.deepEqual(await coverSize(width), [width, (width * 9) / 16])
    assert(statSync(coverDir + '/' + width + '.jpg').size < statSync(coverDir + '/original.jpg').size)
  }
  const image = (size: string) => page.request.get(url + imageURL + size + '.jpg')
  assert.match((await image('480')).headers()['cache-control'], /private.*immutable/)
  assert.equal((await image('481')).status(), 404)
  const savedThumbnail = statSync(coverDir + '/768.jpg').mtimeMs
  unlinkSync(coverDir + '/480.jpg')
  const fallback = await image('480')
  assert.equal(fallback.headers()['cache-control'], 'private, no-store')
  assert.deepEqual(await fallback.body(), await (await image('original')).body())
  const initial = await versions()
  assert(initial.every(Boolean))
  for (const action of [scan, refresh]) {
    const rotating = action === scan ? spinner : refresh.locator('svg')
    await action.click()
    await expect(action).toHaveAttribute('aria-busy', 'true', { timeout: 500 })
    await expect(rotating).toHaveCSS('animation-name', 'spin')
    await expect(rotating).toHaveCSS('animation-play-state', 'running')
    await expect(scanIcon).toHaveCSS('animation-name', 'none')
    await expect(scan).toBeDisabled()
    await expect(refresh).toBeDisabled()
    await page.waitForTimeout(900)
    await expect(action).toHaveAttribute('aria-busy', 'true', { timeout: 100 })
    await expect(rotating).toHaveCSS('opacity', '1')
    await expect(scanIcon).toHaveCSS('opacity', action === scan ? '0' : '1')
    await expect(action).toBeEnabled({ timeout: 15000 })
    await expect(scanIcon).toHaveCSS('opacity', '1')
    await expect(spinner).toHaveCSS('opacity', '0')
    await expect(spinner).toHaveCSS('animation-play-state', 'paused')
    await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'none')
    await until(async () => !(await library()).busy, 'Library scan stalled')
    if (action === scan) {
      assert.deepEqual(await versions(), initial)
      assert.equal(statSync(coverDir + '/768.jpg').mtimeMs, savedThumbnail)
      assert(statSync(coverDir + '/480.jpg').size > 0)
    } else assert.deepEqual(await versions(), initial)
  }
  console.log('Scan fades to a spinner, refresh rotates, and both reset after the job')
  const media = (await library()).items
  const movie = media.find((m) => m.title === 'Summer')!
  const episode = media.find((m) => m.title === 'Island')!
  assert.equal(movie.subtitles[0], 'sv')
  assert.equal(episode.subtitles[0], 'en · track 2')
  await checkSeries(page, url, episode)
  await checkLibraryReturn(page, url, movie)
  const asset = (m: Media, name: string) => page.request.get(url + '/api/assets/' + m.id + '/' + name)
  for (const response of [
    await page.request.get(url + '/api/library'),
    await asset(movie, 'sub0.vtt'),
    await asset(movie, 'sheet1.jpg'),
    await asset(movie, 'sheet999.jpg'),
  ])
    assert.equal(response.headers()['cache-control'], 'private, no-store')
  for (const m of [movie, episode]) {
    assert.equal(m.sheets, 1)
    assert((await (await asset(m, 'sub0.vtt')).text()).includes('My test subtitle'))
    assert((await (await asset(m, 'sheet1.jpg')).body()).length > 1000)
  }
  assert.deepEqual(await request('admin', { action: 'matches', id: episode.id, title: episode.title }), [])
  await request('admin', { action: 'resolve', id: episode.id, title: 'The Island', year: 2020 })
  const assets = work + '/server/assets/' + episode.id
  unlinkSync(assets + '/sheet1.jpg')
  unlinkSync(assets + '/sub0.vtt')
  await admin('scan')
  await until(
    async () => (await asset(episode, 'sheet1.jpg')).ok() && !(await library()).busy,
    'Rescan skipped missing seek previews',
  )
  assert((await (await asset(episode, 'sub0.vtt')).text()).includes('My test subtitle'))
  assert.equal((await library()).items.find((m) => m.id === episode.id)?.title, 'The Island')
  console.log('Embedded tracks, preview repair and manual matching passed')
  const play = { media: movie.id, position: 0, hls: true, maxHeight: 1080, quality: 'Auto' }
  await request('play', play, 400)
  const readyPreparation = (job: string) =>
    page.evaluate(
      (job) =>
        new Promise<Stream>((resolve, reject) => {
          const source = new EventSource('/api/events')
          const timeout = setTimeout(() => {
            source.close()
            reject(new Error('Preparation did not become ready in Activity'))
          }, 10000)
          source.onmessage = (event) => {
            const row = (JSON.parse(event.data).sessions as Stream[]).find((s) => s.job === job)
            if (!row?.preparation?.ready) return
            clearTimeout(timeout)
            source.close()
            resolve(row)
          }
        }),
      job,
    )
  const ticket = 'a'.repeat(32)
  const warm = await request('prepare', { ...play, direct: true, ticket })
  assert(warm.accepted && warm.job && !warm.url)
  const preparing = await readyPreparation(warm.job)
  assert(!JSON.stringify(preparing).includes(ticket))
  assert.equal((await request('admin/history', { id: preparing.playout })).sessions.length, 0)
  await request('heartbeat', { id: preparing.id, position: 30 }, 410)
  const forbidden = await page.request.get(url + '/api/stream/' + preparing.id + '/' + warm.job + '/original')
  assert.equal(forbidden.status(), 403)
  assert.equal(
    (await request('prepare', { ...play, media: episode.id, direct: true, ticket: 'b'.repeat(32) })).accepted,
    false,
  )
  assert((await request('prepare', { ticket, renew: true })).accepted)
  const direct = await request('play', { ...play, direct: true, ticket })
  assert.equal(direct.stream.job, warm.job)
  assert(!direct.stream.preparation)
  assert.equal((await request('prepare', { ticket, renew: true })).accepted, false)
  await until(async () => {
    const view = await request('admin/history', { id: direct.stream.playout })
    if (!view?.sessions?.length) return false
    const events = await request('admin/history', { session: view.sessions[0].id })
    return ['prepare', 'attach', 'play'].every((kind) =>
      events.some((e: { kind: string }) => e.kind === kind),
    )
  }, 'Preparation was not recorded at playback')
  assert.equal(direct.stream.mode, 'Direct play')
  assert.equal(direct.stream.pipeline.encoder, '')
  assert.equal(direct.stream.pipeline.video, 'h264')
  await request('play', { ...play, direct: true, audio: 40 }, 400)
  const range = await page.request.get(url + direct.url, { headers: { Range: 'bytes=42-95' } })
  assert.equal(range.status(), 206)
  assert.equal((await range.body()).length, 54)
  const viewer = await browser.newPage()
  await passkeyDevice(viewer)
  await page.goto(url + '/#admin/users')
  assert(await page.evaluate(() => typeof navigator.clipboard?.writeText === 'function'))
  await mockClipboard('ok')
  const ticketCount = (await admin()).tickets.length
  await btn('Create invite').click()
  const inviteName = modal.getByLabel('Invite name (optional)')
  await expect(inviteName).toBeFocused()
  await page.keyboard.press('Escape')
  await request('admin', { action: 'invite', name: 'x'.repeat(65) }, 400)
  assert.equal((await admin()).tickets.length, ticketCount)
  await btn('Create invite').click()
  await inviteName.fill('  Family room  ')
  await btn('Create link').click()
  await expect(btn('Copy URL')).toBeVisible()
  assert(!(await modal.innerHTML()).includes('#invite/'))
  await btn('Copy URL').click()
  await expect(btn('Copied')).toBeVisible()
  const viewerLink = clipboard.pop()
  assert(viewerLink && viewerLink.startsWith(url + '/#invite/'))
  await page.keyboard.press('Escape')
  await expect(btn('Create invite')).toBeFocused()
  await expect(modal).toHaveCount(0)
  await expect(page.getByText('Family room', { exact: true })).toBeVisible()
  const [ticketId, , expires] = (await admin()).tickets[0]
  await btn('Rename').first().click()
  await expect(inviteName).toHaveValue('Family room')
  await inviteName.fill('Alex')
  await btn('Save').click()
  await expect(modal).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Alex', { exact: true })).toBeVisible()
  assert.deepEqual((await admin()).tickets[0], [ticketId, 'invite', expires, 'Alex'])
  await viewer.goto(viewerLink)
  await expect(viewer.getByLabel('Username')).toHaveValue('')
  await viewer.getByLabel('Username').fill('viewer')
  await viewer.getByRole('button', { name: 'Create passkey' }).click()
  await expect(viewer.getByRole('button', { name: 'Profile' })).toBeVisible()
  assert.equal((await admin()).tickets.length, ticketCount)
  await request('admin', { action: 'rename-invite', id: ticketId, name: 'Already used' }, 400)
  const viewerPost = (path: string, data = {}) =>
    viewer.request.post(url + '/api/' + path, { headers: { Origin: url }, data })
  assert.equal((await viewerPost('admin')).status(), 403)
  assert.equal((await viewerPost('admin/history')).status(), 403)
  for (const action of ['folders', 'sources', 'source-health', 'add-source', 'scan-source'])
    assert.equal((await viewerPost('admin', { action })).status(), 403)
  assert.equal((await viewer.request.get(url + direct.url)).status(), 403)
  const viewerAccount = await (await viewerPost('account')).json()
  const viewerSession = await (await viewerPost('play', { ...play, direct: true })).json()
  await request('heartbeat', { id: direct.stream.id, position: 2 })
  const viewerProgress = async (position: number) => {
    assert((await viewerPost('heartbeat', { id: viewerSession.stream.id, position })).ok())
    const { items } = await (await viewer.request.get(url + '/api/library')).json()
    return items.find((m: Media) => m.id === movie.id)
  }
  assert.equal((await viewerProgress(4)).dismissed, false)
  assert((await viewerPost('library/dismiss', { media: movie.id })).ok())
  assert.equal((await viewerProgress(4)).dismissed, true)
  assert.equal((await library()).items.find((m) => m.id === movie.id)?.dismissed, false)
  assert.equal((await viewerProgress(5)).dismissed, false)
  const viewerItems = async (): Promise<Media[]> =>
    (await (await viewer.request.get(url + '/api/library')).json()).items
  assert((await viewerPost('library/dismiss', { media: movie.id })).ok())
  const beforeMark = (await viewerItems()).find((item) => item.id === movie.id)!
  assert.equal(beforeMark.position, 5)
  assert.equal(beforeMark.dismissed, true)
  const mediaIds = [movie.id, episode.id]
  assert((await viewerPost('library/watched', { media: mediaIds, watched: true })).ok())
  // A stale selection must not partially undo a batch.
  assert.equal(
    (await viewerPost('library/watched', { media: [movie.id, 'removed'], watched: false })).status(),
    400,
  )
  const marked = (await viewerItems()).filter((item) => mediaIds.includes(item.id))
  assert.equal(marked.length, 2)
  assert(marked.every((item) => item.watched))
  assert.deepEqual(
    marked.find((item) => item.id === movie.id),
    { ...beforeMark, watched: true },
  )
  assert.equal((await library()).items.find((m) => m.id === movie.id)?.position, 2)
  await viewer.goto(url + '/#movies')
  const summer = viewer.locator('.mosaic-photo').filter({ hasText: 'Summer' })
  await expect(summer.getByRole('img', { name: 'Watched' })).toBeVisible()
  const hideWatched = viewer.getByRole('button', { name: 'Hide watched movies' })
  await expect(hideWatched).toHaveAttribute('aria-pressed', 'false')
  await expect(hideWatched).toHaveText('')
  await expect(hideWatched).not.toHaveAttribute('title')
  await hideWatched.click()
  await expect(hideWatched).toHaveAttribute('aria-pressed', 'true')
  await expect(hideWatched).not.toHaveAttribute('title')
  await expect(summer).toHaveCount(0)
  await expect(viewer.getByText('No unwatched movies')).toBeVisible()
  await hideWatched.press('Space')
  await expect(hideWatched).toHaveAttribute('aria-pressed', 'false')
  await summer.click({ button: 'right' })
  await expect(viewer.getByRole('menuitem', { name: 'Mark as watched' })).toHaveCount(0)
  await viewer.getByRole('menuitem', { name: 'Mark as unwatched' }).click()
  await expect(summer.getByRole('img', { name: 'Watched' })).toHaveCount(0)
  await hideWatched.click()
  await expect(summer).toBeVisible()
  await summer.click({ button: 'right' })
  await expect(viewer.getByRole('menuitem', { name: 'Mark as watched' })).toBeVisible()
  await expect(viewer.getByRole('menuitem', { name: 'Mark as unwatched' })).toHaveCount(0)
  await viewer.keyboard.press('Escape')
  const unmarked = await viewerItems()
  assert.deepEqual(
    unmarked.find((m) => m.id === movie.id),
    beforeMark,
  )
  assert.equal(unmarked.find((m) => m.id === episode.id)?.watched, true)
  await admin('suspend', viewerAccount.user.id)
  assert.equal((await viewer.request.get(url + viewerSession.url)).status(), 401)
  await viewer.close()
  console.log('Viewer invitation, stream isolation and suspension passed')
  const completed = await request('play', { ...play, media: episode.id, direct: true })
  assert.equal(completed.stream.segments.intro.method, 'named')
  assert.equal(completed.stream.segments.credits.method, 'named')
  assert.equal(direct.stream.segments, undefined)
  const watched = async () => (await library()).items.find((m) => m.id === episode.id)!
  await request('heartbeat', { id: completed.stream.id, position: 0 })
  assert.equal((await watched()).watched, false)
  await request('heartbeat', { id: completed.stream.id, position: episode.duration })
  assert.equal((await watched()).watched, true)
  assert.equal((await watched()).position, 0)
  await request('heartbeat', {
    id: completed.stream.id,
    position: 0,
    stop: true,
    events: [
      { kind: 'skip_intro', seq: 1, at: Date.now(), position: 3, value: 23 },
      { kind: 'next_episode', seq: 2, at: Date.now(), position: 52, nextSeason: 1, nextEpisode: 4 },
    ],
  })
  await until(async () => {
    const view = await request('admin/history', { id: completed.stream.playout })
    if (!view?.sessions?.length) return false
    const events = await request('admin/history', { session: view.sessions[0].id })
    const skip = events.find((e: { kind: string }) => e.kind === 'skip_intro')
    const next = events.find((e: { kind: string }) => e.kind === 'next_episode')
    return (
      skip?.position === 3 &&
      skip.data.value === 23 &&
      next?.position === 52 &&
      next.data.nextSeason === 1 &&
      next.data.nextEpisode === 4
    )
  }, 'Episode actions missing from the outgoing session')
  await request('heartbeat', { id: completed.stream.id, position: 1 }, 410)
  assert.equal((await watched()).watched, true)
  await request('heartbeat', { id: direct.stream.id, position: 3, stop: true })
  console.log('Passkey sign-in, scan, subtitles, opt-in and direct Range passed')
  await until(async () => {
    const list = (await admin()).workers
    return (
      list.length === 2 &&
      list.every((w: { inventory: { devices: unknown[] } }) => w.inventory.devices?.length)
    )
  }, 'Workers missing')
  const data = await admin()
  assert(data.integrations.TMDB_TOKEN.locked)
  await admin('credential', 'OPENSUBTITLES_API_KEY', 'fake-for-tests')
  assert(!JSON.stringify(await admin()).includes('fake-for-tests'))
  await request('admin', { action: 'credential', id: 'TMDB_TOKEN', value: 'test' }, 400)
  await admin('credential', 'OPENSUBTITLES_API_KEY', '')
  const [one, two] = data.workers.sort((a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name),
  )
  const cpu = { enabled: true, limit: 1, disabled: [] }
  const policy = { accepting: true, priority: 100, limit: 2, devices: { cpu } }
  await admin('policy', one.id, policy)
  const transcode = async (q: string, kind: string, item = movie, shared = false) => {
    const p = await request('play', { ...play, media: item.id, quality: q })
    assert(p.stream.reason.includes(kind), p.stream.reason)
    assert.equal(
      p.stream.mode,
      item === episode ? 'Audio transcode' : q === 'Original' ? 'Remux' : 'Transcode',
    )
    assert.equal(p.stream.pipeline.shared, shared)
    assert.equal(p.stream.pipeline.copy_audio, item !== episode)
    const encoder = { CPU: 'libx264', NVENC: 'h264_nvenc', QSV: 'h264_qsv' }[kind]
    assert.equal(p.stream.pipeline.encoder, q === 'Original' ? '' : encoder)
    const res = await page.request.get(url + p.url)
    assert.equal(res.status(), 200)
    const playlist = await res.text()
    assert(playlist.includes('#EXTINF:'))
    const fragment = await page.request.get(url + p.url.replace('index.m3u8', 'part0.m4s'))
    assert((await fragment.body()).length > 1000)
    const { stream } = await request('heartbeat', { id: p.stream.id, position: 5, stop: true })
    assert.equal(stream.source_bytes === 0, shared)
    assert(stream.bytes > 1000)
    assert(stream.upload_bytes > 1000)
    console.log(p.stream.mode, kind, 'fMP4 HLS passed')
  }
  await admin('settings', '', { ...data.settings, max_preparations: 0 })
  assert.equal((await request('prepare', { ...play, ticket })).accepted, false)
  await admin('settings', '', data.settings)
  const speculative = await request('prepare', { ...play, media: episode.id, ticket })
  assert(speculative.accepted)
  await transcode('480p', 'CPU')
  assert.equal((await request('prepare', { ticket, renew: true })).accepted, false)
  console.log('Explicit playback preempts preparations at worker capacity')
  await transcode('Original', 'CPU')
  for (const device of one.inventory.devices) {
    if (device.kind === 'CPU' || !device.encode.includes('h264')) continue
    await admin('policy', one.id, { ...policy, devices: { cpu, [device.id]: cpu } })
    await transcode('720p', device.kind)
  }
  const original = { ...play, quality: 'Original', position: 16, ticket }
  const reservation = await request('prepare', original)
  assert(reservation.accepted && reservation.job)
  const prepared = await readyPreparation(reservation.job)
  assert(prepared.upload_bytes > 0 && prepared.buffer > 0)
  const copied = await request('play', original)
  assert.equal(copied.stream.job, reservation.job)
  const firstPlaylist = await page.request.get(url + copied.url)
  assert.equal(firstPlaylist.status(), 200)
  assert((await firstPlaylist.text()).includes('part1.m4s'), 'Missing continuation after the seek')
  await until(async () => {
    const p = await request('heartbeat', { id: copied.stream.id, position: 16 })
    return p.offset > 10 && p.offset < 11 && p.stream.source_bytes > 0
  }, 'Remote source seek missed the preceding keyframe')
  await request('heartbeat', { id: copied.stream.id, position: 5, stop: true })
  await admin('policy', two.id, { ...policy, priority: 201 })
  await transcode('Original', 'CPU', episode, true)
  await checkTV(page, url, movie)
  await page.goto(url + '/#admin/workers')
  await expect(page.getByRole('heading', { name: 'Workers', exact: true })).toBeVisible()
  await expect(page.locator('.worker .status-chip').first()).toHaveText('Online')
  await expect(page.getByRole('table', { name: 'Workers' })).toBeVisible()
  await expect(page.getByText('Accept new jobs', { exact: true })).toHaveCount(0)
  const configure = btn('Configure').first()
  await configure.click()
  await expect(modal).toHaveCSS('animation-name', 'open-dialog')
  await expect(modal.getByLabel('Worker priority')).toBeVisible()
  await expect(modal.getByLabel('Worker capacity')).toBeVisible()
  await expect(modal.getByRole('switch', { name: 'Accept jobs' })).toBeVisible()
  const reprobe = btn('Probe again').first()
  await reprobe.click()
  await expect(reprobe).toHaveAttribute('aria-busy', 'true')
  await expect(reprobe.locator('svg')).toHaveCSS('animation-name', 'spin')
  await expect(reprobe).toBeEnabled({ timeout: 30000 })
  await btn('Revoke').click()
  const confirmation = page.getByRole('dialog', { name: 'Revoke worker access?' })
  await expect(confirmation).toBeVisible()
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await expect(btn('Revoke')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(configure).toBeFocused()
  assert.equal((await admin()).workers.length, 2)
  await btn('Add new worker').click()
  await expect(btn('Copy token')).toBeVisible()
  await expect(modal.locator('textarea,code')).toHaveCount(0)
  await btn('Close').click()
  await page.goto(url + '/#admin/compatibility')
  const scrollbar = page.locator('.page-scroll')
  await expect(scrollbar).toBeVisible()
  const width = await page.locator('.admin-main').evaluate((el) => el.clientWidth)
  assert(await page.evaluate(() => document.documentElement.clientWidth === window.innerWidth))
  await scrollbar.click({ position: { x: 6, y: 850 } })
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await page.evaluate(() => scrollTo(0, 0))
  const probe = page.getByRole('button', { name: /^Probe details for / }).first()
  await expect(probe).not.toHaveAttribute('title')
  await probe.click()
  await expect(modal).toHaveAccessibleName('Probe details')
  await expect(scrollbar).toBeHidden()
  assert.equal(await page.locator('.admin-main').evaluate((el) => el.clientWidth), width)
  if (process.env.KINO_SCREENSHOT)
    await page.screenshot({ path: work + '/../kino-probe.jpg', animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(probe).toBeFocused()
  await page.goto(url + '/#admin/workers')
  await expect(btn('Add new worker')).toBeVisible()
  console.log('Kino dialogs, keyboard focus and overlay scrolling passed')
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-workers.jpg' })
  await page.goto(url + '/#admin/performance')
  await expect(page.getByText('CPU utilization', { exact: true })).toBeVisible({ timeout: 15000 })
  const timeRange = page.getByRole('combobox', { name: 'Time range' })
  const widthChanges = () =>
    timeRange.evaluate((button) =>
      button
        .parentElement!.getAnimations()
        .some((a) => (a.effect as KeyframeEffect).getKeyframes().some((frame) => 'width' in frame)),
    )
  const initialWidth = (await timeRange.boundingBox())!.width
  await timeRange.click()
  await page.getByRole('option', { name: '24 hours' }).click()
  assert(await widthChanges())
  await expect.poll(widthChanges).toBe(false)
  assert((await timeRange.boundingBox())!.width > initialWidth)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await timeRange.click()
  await page.getByRole('option', { name: '5 min', exact: true }).click()
  assert(!(await widthChanges()))
  assert.equal((await timeRange.boundingBox())!.width, initialWidth)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await timeRange.click()
  await page.getByRole('option', { name: 'Custom range' }).click()
  await expect(modal).toHaveAccessibleName('Custom time range')
  await btn('Cancel').click()
  await expect(modal).toHaveCount(0)
  const warming = page.waitForResponse(
    (r) => r.url() === url + '/api/prepare' && r.request().postDataJSON().media === movie.id,
  )
  await page.goto(url + '/#title/' + movie.id)
  const heroJob = await (await warming).json()
  assert(heroJob.accepted)
  const playing = page.waitForResponse((r) => r.url() === url + '/api/play')
  await page.locator('a.primary[href="#play/' + movie.id + '"]').click()
  assert.equal((await (await playing).json()).stream.job, heroJob.job)
  await until(
    () => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime > 0 && !v.paused),
    'Browser did not play',
  )
  await btn('Playback quality').click()
  await expect(page.locator('.option-panel:not([inert])')).toHaveCSS('transition-property', /transform/)
  await page.getByRole('button', { name: '480p 1.5 Mbps', exact: true }).click()
  await until(
    () => page.locator('video').evaluate((v: HTMLVideoElement) => v.videoHeight === 480 && !v.paused),
    'Resolution change failed',
  )
  await expect(page.getByText('My test subtitle')).toBeVisible()
  await btn('Playback info').click()
  await expect(page.getByText('480p H.264 1.5 Mbps', { exact: true })).toBeVisible()
  await expect(page.getByText('libx264', { exact: true })).toBeVisible()
  await expect(page.getByText('Transcode speed', { exact: true })).toBeVisible()
  await expect(page.getByText('Browser buffer', { exact: true })).toBeVisible()
  await expect(page.getByText('Server buffer', { exact: true })).toBeVisible()
  assert(
    await page
      .locator('.stats-panel')
      .evaluate(
        (panel) =>
          panel.querySelector('dl')!.getBoundingClientRect().bottom <=
          panel.querySelector('a')!.getBoundingClientRect().top,
      ),
  )
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-player.jpg' })
  await btn('Playback info').click()
  const stats = page.locator('.stats-panel')
  await expect(stats.locator('p')).toHaveCount(0)
  await expect(btn('Playback info').locator('.info-lock')).toBeVisible()
  await expect(stats.locator('h3 svg')).toBeVisible()
  await expect(stats).toHaveCSS('opacity', '0.84')
  await btn('Subtitles').click()
  await expect(stats).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(stats).toHaveCSS('transform', 'none')
  const raised = (await stats.boundingBox())!.y
  await expect(page.locator('.player')).toHaveClass(/quiet/)
  await expect(page.locator('.player .screen')).toHaveCSS('cursor', 'none')
  await expect(stats).toBeVisible()
  await expect.poll(async () => (await stats.boundingBox())!.y).toBeGreaterThan(raised + 75)
  await page.mouse.move(30, 30)
  await expect(page.locator('.player .screen')).toHaveCSS('cursor', 'pointer')
  await expect(stats).toHaveCSS('transform', 'none')
  await btn('Playback info').click()
  await expect(stats).toBeHidden()
  await expect(btn('Playback info')).toHaveAttribute('aria-expanded', 'false')
  const oldTime = Number(await page.getByLabel('Seek').inputValue())
  const seekRequest = page.waitForResponse((r) => r.url() === url + '/api/play')
  await btn('Forward 10 seconds').click()
  const seekResult = await (await seekRequest).json()
  assert(seekResult.offset >= oldTime + 9.9)
  await until(
    async () =>
      Number(await page.getByLabel('Seek').inputValue()) >= oldTime + 10 &&
      page
        .locator('video')
        .evaluate((v: HTMLVideoElement) => v.currentTime > 0.1 && v.currentTime < 3 && !v.paused),
    'HLS seek failed',
  )
  await page.mouse.move(30, 30)
  await btn('Exit player').click()
  await expect(page.getByText('Resume', { exact: true })).toBeVisible()
  await page.goto(url + '/#home')
  const watching = page.locator('section').filter({ hasText: 'Continue watching' })
  const card = watching.locator('.mosaic-photo').filter({ hasText: 'Summer' })
  const progress = card.locator('.progress')
  await expect(progress).toBeVisible()
  await expect(
    page.locator('section').filter({ hasText: 'Recently added' }).locator('.progress'),
  ).toHaveCount(0)
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 940 })
    const box = (await card.boundingBox())!
    const bar = (await progress.boundingBox())!
    assert.equal(bar.width, box.width)
    assert.equal(bar.y + bar.height, box.y + box.height)
  }
  const recent = page.locator('section').filter({ hasText: 'Recently added' })
  const menu = page.getByRole('menu', { name: 'Summer' })
  const start = menu.getByRole('menuitem', { name: 'Play' })
  const remove = menu.getByRole('menuitem', { name: 'Remove from Continue watching' })
  await card.hover()
  await expect(watching.getByRole('button')).toHaveCount(0)
  await expect(menu).toBeHidden()
  await card.click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Mark as watched' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Mark as unwatched' })).toHaveCount(0)
  await expect(start).toHaveAttribute('href', '#play/' + movie.id)
  await expect(remove).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(card).toBeFocused()
  await recent.getByText('Summer').click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Mark as watched' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Mark as unwatched' })).toHaveCount(0)
  await expect(remove).toHaveCount(0)
  await page.keyboard.press('Escape')
  await card.press('Shift+F10')
  await expect(start).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(remove).toBeFocused()
  const savedPosition = (await library()).items.find((m) => m.id === movie.id)!.position
  await page.keyboard.press('Enter')
  await expect(card).toHaveCount(0)
  await expect(page).toHaveURL(url + '/#home')
  await page.reload()
  await expect(recent.getByText('Summer')).toBeVisible()
  await expect(card).toHaveCount(0)
  const dismissed = (await library()).items.find((m) => m.id === movie.id)!
  assert.equal(dismissed.dismissed, true)
  assert.equal(dismissed.position, savedPosition)
  await recent.getByText('Summer').click()
  await expect(page.getByText('Resume', { exact: true })).toBeVisible()
  console.log('Continue watching menu, dismissal, resume, playback updates and viewer isolation passed')
  await page.goto(url + '/#admin/activity')
  const sessionsPanel = page.locator('.admin-box').first()
  await expect(sessionsPanel).toContainText('Nothing playing')
  const resizing = (growing: boolean) =>
    sessionsPanel.evaluate(
      (box, growing) =>
        new Promise<boolean>((resolve) => {
          const observer = new MutationObserver(() => {
            for (const animation of box.getAnimations()) {
              const frames = (animation.effect as KeyframeEffect).getKeyframes()
              const change = parseFloat(String(frames.at(-1)?.height)) - parseFloat(String(frames[0].height))
              if (growing ? change > 0 : change < 0) {
                observer.disconnect()
                resolve(true)
              }
            }
          })
          observer.observe(box, { childList: true })
          setTimeout(() => {
            observer.disconnect()
            resolve(false)
          }, 6000)
        }),
      growing,
    )
  const growing = resizing(true)
  const active = await request('play', { ...play, quality: '480p' })
  assert(await growing, 'Session panel should expand when playback starts')
  assert.equal((await page.request.get(url + active.url)).status(), 200)
  assert.equal((await page.request.get(url + active.url.replace('index.m3u8', 'part0.m4s'))).status(), 200)
  const inspect = btn('Inspect Summer')
  await expect(inspect).toHaveCount(1)
  await expect(inspect.locator('img')).toHaveAttribute('src', '/api/artwork/' + dismissed.cover + '/480.jpg')
  const details = page.locator('.session-row').filter({ has: inspect }).locator('.disclosure')
  await expect(details).toBeHidden()
  await expect(details).toHaveCSS('transition-property', /grid-template-rows/)
  await inspect.click()
  await expect(details).toHaveCSS('opacity', '1')
  await expect(inspect).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('Shared storage', { exact: true })).toBeVisible()
  await expect(page.getByText('Sent to worker', { exact: true })).toBeVisible()
  await expect(page.getByText('From worker', { exact: true })).toBeVisible()
  await expect(page.locator('.session-expanded').getByText('Sent to viewer').locator('..')).not.toContainText(
    '0.0 MB',
  )
  await page.locator('.session-expanded').getByRole('link', { name: 'Playback history' }).click()
  await expect(page).toHaveURL(url + '/#admin/history/' + active.stream.playout)
  await expect(page.locator('.view-device')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Session details' })).toBeVisible()
  const timeline = page.getByRole('list', { name: 'Playback events' })
  await expect(timeline.getByText('Stream opened')).toBeVisible()
  await timeline.locator('button').first().click()
  const addedRow = timeline.evaluate(
    (list) =>
      new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          observer.disconnect()
          resolve(
            list
              .lastElementChild!.getAnimations()
              .some((a) =>
                (a.effect as KeyframeEffect).getKeyframes().some((frame) => frame.height === '0px'),
              ),
          )
        })
        observer.observe(list, { childList: true })
        setTimeout(() => {
          observer.disconnect()
          resolve(false)
        }, 8000)
      }),
  )
  await request('heartbeat', {
    id: active.stream.id,
    position: 0,
    events: [{ kind: 'playing', at: Date.now(), seq: 1, position: 0 }],
  })
  assert(await addedRow, 'New playback events should expand in place')
  await expect(timeline.locator('button').first()).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: 'Back to Activity' }).click()
  await expect(page.locator('.admin-main')).toHaveCSS('animation-name', 'library-in')
  await expect(inspect).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: 'View title' }).click()
  await expect(btn('Profile')).toBeVisible()
  await page.goBack()
  await expect(inspect).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: 'View title' }).click()
  await btn('Profile').click()
  await page.getByRole('link', { name: 'Administration' }).click()
  await expect(inspect).toHaveAttribute('aria-expanded', 'false')
  await inspect.click()
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-activity.jpg' })
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-mobile.jpg' })
  await inspect.click()
  await expect(inspect).toHaveAttribute('aria-expanded', 'false')
  await expect(details).toBeHidden()
  await page.setViewportSize({ width: 1440, height: 940 })
  const shrinking = resizing(false)
  await request('heartbeat', { id: active.stream.id, position: 0, stop: true })
  assert(await shrinking, 'Session panel should shrink when playback stops')
  console.log('Playback info and responsive activity details passed')
  // The fixture has keyframes at 10.42 and 20.83 seconds. Leave just one
  // second after the resume point, then withhold the continuation.
  await request('heartbeat', {
    id: (await request('play', { ...play, media: episode.id })).stream.id,
    position: 19.8,
    stop: true,
  })
  await page.goto('about:blank')
  let releasePart!: () => void
  const held = new Promise<void>((resolve) => (releasePart = resolve))
  await page.route('**/part1.m4s', async (route) => {
    await held
    await route.continue()
  })
  const video = page.locator('video')
  try {
    await page.goto(url + '/#play/' + episode.id)
    await page.waitForFunction(() => {
      const el = document.querySelector('video')
      return el && !el.seeking && el.currentTime > 9 && el.buffered.length > 0
    })
    await expect(page.getByRole('status', { name: 'Buffering' })).toBeVisible()
    assert(await video.evaluate((v: HTMLVideoElement) => v.paused && v.buffered.end(0) - v.currentTime < 2))
    await page.mouse.move(30, 30)
    await btn('Pause').click()
    await expect(btn('Play')).toBeVisible()
  } finally {
    releasePart()
  }
  await until(
    () => video.evaluate((v: HTMLVideoElement) => v.buffered.end(0) - v.currentTime >= 2),
    'Browser did not receive the held segment',
  )
  await expect(video).toHaveJSProperty('paused', true)
  await btn('Play').click()
  await until(
    () => video.evaluate((v: HTMLVideoElement) => v.currentTime > 9 && v.currentTime < 12 && !v.paused),
    'Video copy did not resume after receiving the second segment',
  )
  await page.unroute('**/part1.m4s')
  const resumed = Number(await page.getByLabel('Seek').inputValue())
  assert(resumed >= 19.7 && resumed < 23)
  await page.mouse.move(30, 30)
  await btn('Exit player').click()
  console.log('Browser player, quality switch, progress and performance charts passed')
  await page.goto(url + '/#admin/workers')
  await page
    .locator('.worker')
    .filter({ hasText: two.name })
    .getByRole('button', { name: 'Configure' })
    .click()
  await btn('Revoke').click()
  // Only active jobs fail over. Let the dialog settle before starting the short clip.
  const revoke = confirmation.getByRole('button', { name: 'Revoke' })
  await revoke.click({ trial: true })
  const pending = await request('play', { ...play, quality: '480p', position: 5 })
  assert.equal(pending.stream.worker, two.id)
  await revoke.click()
  await expect(modal).toHaveCount(0)
  await until(async () => {
    const p = await request('heartbeat', { id: pending.stream.id, position: 5 })
    return (
      p.stream.worker === one.id &&
      p.stream.job !== pending.stream.job &&
      !p.stream.pipeline.shared &&
      p.stream.pipeline.worker_name === 'Worker1' &&
      p.offset === 5 &&
      p.stream.quality === '480p'
    )
  }, 'Worker failover failed')
  await request('heartbeat', { id: pending.stream.id, position: 5, stop: true })
  console.log('Priority and same-quality failover passed')
  assert.equal((await admin()).workers.length, 1)
  // Resume moves a paused viewing across players. A separate concurrent start must branch.
  const history = async (id: string) => request('admin/history', { id })
  const openPlayer = async (position: number, resume: boolean) =>
    request('play', {
      ...play,
      direct: true,
      position,
      resume,
      player: crypto.randomUUID().replaceAll('-', ''),
    })
  const firstView = await openPlayer(0, false)
  const timings = []
  for (let i = 0; i < 20; i++) {
    const start = performance.now()
    await request('heartbeat', { id: firstView.stream.id, position: 0 })
    timings.push(performance.now() - start)
  }
  timings.sort((a, b) => a - b)
  console.log(
    '20 local playback heartbeats, median',
    timings[9].toFixed(1),
    'ms, p95',
    timings[18].toFixed(1),
    'ms',
  )
  const audioEvent = {
    at: Date.now() - 1300,
    kind: 'av_audio_error',
    seq: 1,
    position: 3,
    code: 'PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC',
    fatal: false,
    message: 'https://private',
    value: 1,
  }
  await request('heartbeat', {
    id: firstView.stream.id,
    position: 4,
    paused: true,
    events: [
      audioEvent,
      audioEvent,
      { kind: 'progressing', at: audioEvent.at + 1000, seq: 2, position: 4 },
      { kind: 'pause', at: Date.now(), seq: 3, position: 4 },
    ],
  })
  const secondView = await openPlayer(4, true)
  assert.equal(firstView.stream.playout, secondView.stream.playout)
  await request('heartbeat', { id: secondView.stream.id, position: 7 })
  await request('heartbeat', { id: firstView.stream.id, position: 4, stop: true })
  assert.equal((await library()).items.find((m) => m.id === movie.id)?.position, 7)
  const concurrent = await openPlayer(7, true)
  assert.notEqual(concurrent.stream.playout, secondView.stream.playout)
  await request('heartbeat', { id: concurrent.stream.id, position: 8, stop: true })
  await request('heartbeat', { id: secondView.stream.id, position: 9, stop: true })
  await until(
    async () => (await history(firstView.stream.playout)).sessions.length === 2,
    'History did not group the two players',
  )
  const viewing = await history(firstView.stream.playout)
  assert.equal(viewing.item.problems, 1)
  const recorded = await request('admin/history', { session: viewing.sessions[1].id })
  assert.equal(recorded.filter((e: { kind: string }) => e.kind === 'av_audio_error').length, 1)
  const restarted = await openPlayer(0, false)
  assert.notEqual(restarted.stream.playout, firstView.stream.playout)
  await request('heartbeat', {
    id: restarted.stream.id,
    position: 25,
    stop: true,
    events: [{ kind: 'ended', at: Date.now(), seq: 1, position: 25 }],
  })
  await until(
    async () => (await history(restarted.stream.playout)).item?.status === 'Completed',
    'Missing completion',
  )
  const historyStart = performance.now()
  await page.goto(url + '/#admin/history')
  await expect(page.locator('.view-title').first()).toBeVisible()
  console.log('History first row visible in', Math.round(performance.now() - historyStart), 'ms')
  const panel = page.locator('.history-table')
  const columns = () =>
    panel.locator('th').evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().x))
  const before = await columns()
  const heldFilter = Promise.withResolvers<void>()
  await page.route('**/api/admin/history', async (route) => {
    if (route.request().postDataJSON().issues) await heldFilter.promise
    await route.continue()
  })
  await page.getByLabel('Search playback history').fill('Summer')
  await btn('Problems only').click()
  await expect(panel).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.view-row').first()).toBeVisible()
  heldFilter.resolve()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('.view-row').first()).toContainText('Summer')
  assert.deepEqual(await columns(), before)
  await expect(page.locator('.view-row time').first()).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-history.png' })
  const row = page.locator('.view-title').first()
  await row.click()
  await expect(page).toHaveURL(/#admin\/history\/[^/]+$/)
  const playbackPage = page.locator('.playback-details')
  await expect(modal).toHaveCount(0)
  await expect(playbackPage.getByRole('heading', { level: 1 })).toContainText('Summer')
  const tabs = playbackPage.getByRole('tab')
  const sessionPanel = playbackPage.getByRole('tabpanel')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(sessionPanel).toHaveCount(1)
  await expect(sessionPanel).toHaveAttribute('id', 'session-' + viewing.sessions[0].id)
  const event = sessionPanel.locator('.view-event').first()
  await event.locator('button').click()
  await expect(event.locator('.event-facts')).toBeVisible()
  await expect(event.locator('.event-facts')).toHaveCSS('margin-top', '8px')
  await expect(event.locator('dl + dl').first()).toHaveCSS('border-top-width', '1px')
  await expect(event.getByText('Video codec').locator('+ dd')).toHaveText('H.264')
  await expect(event.getByText('Job', { exact: true }).locator('+ dd code')).toHaveCSS('font-family', /mono/)
  await expect(sessionPanel.locator('.view-details code')).toHaveText(viewing.sessions[0].id)
  await expect(event.locator('.disclosure')).toHaveCSS('opacity', '1')
  await event.locator('button').click()
  await expect(event.locator('.disclosure')).toHaveCSS('transition-property', /grid-template-rows/)
  await expect(event.locator('.event-facts')).toBeHidden()
  await expect(event.locator('.event-facts')).toHaveCount(1)
  await event.locator('button').click()
  await tabs.first().press('ArrowDown')
  await expect(tabs.last()).toBeFocused()
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true')
  await sessionPanel.getByText('AVPlay audio error').click()
  const issue = sessionPanel.locator('.view-event[data-problem=true] .event-facts')
  await expect(issue).toContainText('Unsupported audio codec')
  await expect(issue).toContainText('PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC')
  await expect(issue).toContainText('Position advanced after 1 s')
  await expect(issue).not.toContainText('Value')
  assert(!JSON.stringify(recorded).includes('private'))
  await tabs.last().click()
  await expect(sessionPanel).toHaveAttribute('id', 'session-' + viewing.sessions[1].id)
  await tabs.first().click()
  await expect(sessionPanel.getByText('AVPlay audio error')).toHaveCount(0)
  await expect(event.locator('.event-facts')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(playbackPage).toBeVisible()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.KINO_SCREENSHOT) {
    await page.screenshot({ path: work + '/../kino-history-mobile.png', animations: 'disabled' })
  }
  await page.getByRole('link', { name: 'Back to playback history' }).click()
  await expect(row).toBeFocused()
  await expect(page.getByLabel('Search playback history')).toHaveValue('Summer')
  await expect(btn('Problems only')).toHaveAttribute('aria-pressed', 'true')
  await page.goForward()
  await expect(event).toBeVisible()
  await page.reload()
  await expect(event).toBeVisible()
  await page.getByRole('link', { name: 'Back to playback history' }).click()
  await expect(panel).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 940 })
  console.log(
    'Playback history, handoff, stale progress, concurrent starts, deduplication and restart passed',
  )
  // A direct-play error travels with a replacement request, but belongs to the old job.
  const source = await openPlayer(0, false)
  const replacementPlan = await request('play', {
    ...play,
    direct: true,
    previous: source.stream.id,
    events: [
      { kind: 'player_error', code: 'MEDIA_ERR_DECODE', fatal: true, at: Date.now(), seq: 1, position: 2 },
      { kind: 'fallback', at: Date.now(), seq: 2, position: 2 },
    ],
  })
  await request('heartbeat', {
    id: replacementPlan.stream.id,
    position: 3,
    stop: true,
    events: [
      {
        kind: 'hls_error',
        code: 'fragLoadError',
        http_status: 503,
        fatal: false,
        at: Date.now(),
        seq: 3,
        position: 2,
      },
      { kind: 'playing', at: Date.now(), seq: 4, position: 3 },
    ],
  })
  await until(
    async () => (await history(source.stream.playout)).item?.problems === 2,
    'Missing playback error history',
  )
  const device = (await history(source.stream.playout)).sessions[0]
  const logged = await request('admin/history', { session: device.id })
  assert(
    logged.some(
      (e: { job: string; data: { code: string } }) =>
        e.job === source.stream.job && e.data.code === 'MEDIA_ERR_DECODE',
    ),
  )
  assert(
    logged.some(
      (e: { job: string; data: { code: string; http_status: number } }) =>
        e.job === replacementPlan.stream.job && e.data.code === 'fragLoadError' && e.data.http_status === 503,
    ),
  )
  await checkSources(page, url, work)
  const recovery = Bun.spawnSync(['target/debug/kino-server', 'recover', 'emil']).stdout.toString().trim()
  const replacement = await browser.newPage()
  await passkeyDevice(replacement)
  await replacement.goto(recovery)
  await replacement.getByRole('button', { name: 'Create passkey' }).click()
  await expect(replacement.getByRole('button', { name: 'Profile' })).toBeVisible()
  const account = await (
    await replacement.request.post(url + '/api/account', { headers: { Origin: url }, data: {} })
  ).json()
  assert.equal(account.keys.length, 1)
  assert.equal(account.sessions.length, 1)
  await replacement.close()
  await page.reload()
  await expect(signIn).toBeVisible()
  const initialBounds = await submit.boundingBox()
  await signIn.click()
  await expect(submit).toHaveAccessibleName('Passkey not recognized')
  await expect(submit).toBeDisabled()
  await expect(submit).toHaveCSS('background-color', 'rgb(255, 112, 108)')
  assert.deepEqual(await submit.boundingBox(), initialBounds)
  await expect(page.getByRole('alert')).toHaveText('Passkey not recognized')
  await page.waitForTimeout(1000)
  await expect(submit).toHaveAccessibleName('Passkey not recognized', { timeout: 100 })
  await expect(signIn).toBeEnabled({ timeout: 1800 })
  await expect(page.getByRole('alert')).toBeEmpty()
  assert.deepEqual(await submit.boundingBox(), initialBounds)
  console.log('Unknown passkey error and automatic reset passed')
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('Recovery and worker revocation passed')
} catch (e) {
  console.error(
    (await page.locator('body').innerText()).replace(/[\w-]{40,}/g, '[redacted]').slice(0, 400),
    errors,
  )
  throw e
} finally {
  await browser.close()
}
