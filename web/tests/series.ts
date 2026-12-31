import { expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import type { Media } from '../src/api'

export async function checkLibraryReturn(page: Page, origin: string, movie: Media) {
  const tab = await page
    .context()
    .browser()!
    .newPage({
      storageState: await page.context().storageState(),
      serviceWorkers: 'block',
    })
  const items = Array.from({ length: 60 }, (_, i) => ({
    ...movie,
    id: 'film-' + i,
    title: 'Film ' + i,
    watched: i % 5 === 0,
    genres: [i % 2 ? 'Drama' : 'Action'],
    cover: i === 0 ? 'film-0' : null,
  }))
  await tab.route(origin + '/api/library', (r) => r.fulfill({ json: { items, busy: false } }))
  let attempts = 0
  await tab.route(origin + '/api/artwork/film-0/*.jpg', (r) =>
    ++attempts === 1
      ? r.fulfill({ status: 503 })
      : r.fulfill({ path: 'mock/public/art/severance-still.jpg' }),
  )

  // Stall the first admin chunk. Navigation must retain the library until it is ready.
  const gate = Promise.withResolvers<void>()
  let preloaded = false
  await tab.route(origin + '/admin-*.js', async (r) => {
    preloaded = true
    await gate.promise
    await r.continue()
  })
  try {
    await tab.goto(origin + '/#movies', { waitUntil: 'domcontentloaded' })
    const tiles = tab.locator('.mosaic-photo')
    await expect.poll(() => preloaded).toBe(true)
    await expect.poll(() => attempts).toBe(2)
    await expect(tiles.first().locator('img')).toBeVisible()
    const genre = tab.getByRole('combobox', { name: 'Genre' })
    const sort = tab.getByRole('combobox', { name: 'Sort by' })
    const hide = tab.locator('.hide-watched')
    await genre.click()
    await tab.getByRole('option', { name: 'Drama' }).click()
    await sort.click()
    await tab.getByRole('option', { name: 'Title' }).click()
    await hide.click()
    await expect(tiles).toHaveCount(24)
    const tile = tiles.nth(18)
    await tile.scrollIntoViewIfNeeded()
    const offset = await tab.evaluate(() => scrollY)
    assert(offset > 0)
    await tile.click()
    await expect(tab.locator('.feature')).toBeVisible()
    await tab.goBack()
    await expect(tile).toBeFocused()
    await expect(genre).toHaveText('Drama')
    await expect(sort).toHaveText('Title')
    await expect(hide).toHaveAttribute('aria-pressed', 'true')
    assert.equal(await tab.evaluate(() => scrollY), offset)
    await tab.getByRole('button', { name: 'Search', exact: true }).click()
    const query = tab.getByRole('combobox', { name: 'Search your library' })
    await query.fill('Film 4')
    const result = tab.locator('.search-results a').nth(3)
    await result.click()
    await expect(tab.locator('.feature')).toBeVisible()
    await tab.goBack()
    await expect(query).toHaveValue('Film 4')
    await expect(result).toHaveAttribute('aria-selected', 'true')
    await tab.keyboard.press('Escape')
    await tab.locator('.avatar').click()
    await tab.getByRole('link', { name: 'Administration' }).click()
    await expect(tab).toHaveURL(/#admin\/activity$/)
    await tab.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    await expect(tab.locator('.library-view')).toBeVisible()
    await expect(tab.locator('.loading-screen')).toHaveCount(0)
    gate.resolve()
    const rail = tab.locator('.admin-rail')
    const main = tab.locator('.admin-main')
    await expect(rail).toHaveCSS('animation-name', 'library-in')
    await expect(tab).toHaveTitle('Administration - Kino')
    await expect(main).toHaveCSS('animation-name', 'library-in')
    const sidebar = await rail.elementHandle()
    const activity = await main.elementHandle()
    await rail.getByRole('link', { name: 'Workers' }).click()
    await expect(main.getByRole('heading', { name: 'Workers', level: 1 })).toBeVisible()
    await expect(main).toHaveCSS('animation-name', 'library-in')
    await expect(tab).toHaveTitle('Administration - Kino')
    assert(await sidebar!.evaluate((el) => el.isConnected))
    assert(await activity!.evaluate((el) => !el.isConnected))
  } finally {
    gate.resolve()
    await tab.close()
  }
  console.log('Desktop image retry, filtered Back, Search and cold administration transition passed')
}

// Use a second tab so the playback and admin test sessions remain untouched.
export async function checkSeries(page: Page, origin: string, media: Media) {
  const tab = await page
    .context()
    .browser()!
    .newPage({ storageState: await page.context().storageState(), hasTouch: true })
  const items = [
    'First light',
    'The long way home',
    'Nightfall',
    'The Happiness of All Mankind',
    'The crossing',
  ].map((name, i) => ({
    ...media,
    id: 'episode-' + i,
    cover: 'episode-' + i,
    title: 'Island',
    tmdb: 123,
    season: 1,
    episode: i + 1,
    episode_title: name,
    duration: 4000,
    watched: i === 0,
    position: i === 1 ? 150 : 0,
    genres: ['Drama', 'History'],
    overview:
      'An island community waits as a small group of neighbors sets off on a journey to discover the source of a mysterious light across the water.',
    subtitles: Array.from({ length: 25 }, (_, n) => 'en · track ' + (n + 3)),
    audio: ['eng', 'jpn'].map((language) => ({ language, codec: 'aac', channels: 6, index: 1 })),
    width: 1920,
    height: 960,
  }))
  const urls = ['/api/library', '/api/artwork/episode-*/*.jpg', '/api/play']
  await tab.route(origin + urls[0], (route) => route.fulfill({ json: { items, busy: false } }))
  await tab.route(origin + '/api/library/watched', (route) => {
    const { media, watched } = route.request().postDataJSON()
    for (const item of items) {
      if (!media.includes(item.id)) continue
      item.watched = watched
    }
    return route.fulfill({ json: {} })
  })
  await tab.route(origin + urls[1], (route) => route.fulfill({ path: 'mock/public/art/severance-still.jpg' }))
  const intents: string[] = []
  await tab.route(origin + '/api/prepare', (route) => {
    const { media, release } = route.request().postDataJSON()
    if (media) intents.push(media)
    if (release) intents.push('release')
    return route.fulfill({ json: { accepted: !release, job: 'mock' } })
  })
  let attempts = 0
  await tab.route(origin + urls[2], async (route) => {
    attempts++
    if (attempts === 2) await new Promise((resolve) => setTimeout(resolve, 700))
    await route.fulfill({
      status: 400,
      json: { error: 'No compatible stream. Check the browser, worker capacity and enabled encoders.' },
    })
  })
  await tab.goto(origin + '/#series')
  const container = tab.locator('.mosaic-photo')
  await expect(container).toHaveCount(1)
  await expect(container).toContainText('5 episodes')
  await expect(tab.getByRole('button', { name: 'Hide watched movies' })).toHaveCount(0)
  await expect(tab.locator('.view-play')).toHaveCount(0)
  await container.click()
  const cards = tab.locator('.episode-card')
  await expect(cards).toHaveCount(5)
  await cards.first().focus()
  await cards.nth(1).focus()
  await expect.poll(() => intents).toEqual(['episode-1'])
  await cards.nth(1).blur()
  await expect.poll(() => intents).toEqual(['episode-1', 'release'])
  await expect(cards.locator('small')).toHaveText(items.map(() => '1h 7m'))
  await expect(cards.getByRole('img', { name: 'Watched' })).toHaveCount(1)
  const watched = cards.first().locator('.episode-thumbnail')
  const check = watched.getByRole('img', { name: 'Watched' })
  await expect(check).toBeVisible()
  await expect(watched.locator('img')).not.toHaveCSS('filter', 'none')
  await expect(cards.nth(2).locator('img')).toHaveCSS('filter', 'none')
  const frame = (await watched.boundingBox())!
  const mark = (await check.boundingBox())!
  assert.ok(mark.x > frame.x + frame.width * 0.75 && mark.y < frame.y + frame.height * 0.25)
  await expect(cards.locator('.progress')).toHaveCount(1)
  const progress = cards.nth(1).locator('.progress')
  await expect(progress).toBeVisible()
  const thumbnail = (await cards.nth(1).locator('.episode-thumbnail').boundingBox())!
  const bar = (await progress.boundingBox())!
  const fill = (await progress.locator('span').boundingBox())!
  assert.equal(bar.width, thumbnail.width)
  assert.equal(bar.y + bar.height, thumbnail.y + thumbnail.height)
  assert.ok(Math.abs(fill.width - (bar.width * 150) / 4000) < 1)
  if (process.env.KINO_SCREENSHOT)
    await tab.screenshot({ path: '/tmp/kino-episodes-check.jpg', animations: 'disabled' })
  await tab.setViewportSize({ width: 375, height: 720 })
  const season = tab.getByRole('button', { name: /^Season 1 .*watched/ })
  await expect(season).toHaveAttribute('aria-expanded', 'true')
  await season.tap()
  await expect(cards).toHaveCount(0)
  await season.tap()
  const touch = await tab.context().newCDPSession(tab)
  const first = (await cards.first().boundingBox())!
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: first.x + 35, y: first.y + 35 }],
  })
  const undo = tab.getByRole('menuitem', { name: 'Mark as unwatched' })
  await expect(undo).toBeVisible()
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await undo.tap()
  await expect(season).toContainText('0 of 5 watched')
  await tab.getByRole('button', { name: 'Season 1 actions' }).tap()
  await expect(tab.getByRole('menuitem', { name: 'Mark season as unwatched' })).toHaveCount(0)
  await tab.getByRole('menuitem', { name: 'Mark season as watched' }).tap()
  await expect(season).toHaveAttribute('aria-expanded', 'false')
  await tab.reload()
  await expect(season).toHaveAttribute('aria-expanded', 'false')
  await season.tap()
  await expect(cards.locator('.episode-check')).toHaveCount(5)
  await cards.nth(3).scrollIntoViewIfNeeded()
  const before = await tab.evaluate(() => scrollY)
  await cards.nth(3).tap()
  await expect(tab.locator('.feature h1')).toHaveText(items[3].episode_title)
  await tab.goBack()
  await expect(season).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => tab.evaluate(() => scrollY)).toBe(before)
  await expect(progress).toBeVisible()
  await tab.getByRole('button', { name: 'Island actions', exact: true }).tap()
  await tab.getByRole('menuitem', { name: 'Mark series as unwatched' }).tap()
  await expect(season).toContainText('0 of 5 watched')
  await expect(progress).toBeVisible()
  await tab.setViewportSize({ width: 1280, height: 720 })
  await expect(season).toHaveCount(0)
  await cards.nth(3).click()
  await expect(tab.locator('.feature h1')).toHaveText(items[3].episode_title)
  await expect(tab.locator('.series-link')).toHaveText('Island')
  await expect(tab.locator('.episode-grid,.mosaic-grid')).toHaveCount(0)
  await tab.getByRole('button', { name: 'Island S1 E4 actions' }).click()
  await tab.getByRole('menuitem', { name: 'Mark as watched' }).click()
  await expect.poll(() => items[3].watched).toBe(true)
  await tab.getByRole('button', { name: 'and 23 more…' }).click()
  await expect(tab.getByRole('dialog')).toContainText('Track 27')
  await tab.keyboard.press('Escape')
  for (const [width, height] of [
    [1920, 970],
    [1280, 720],
    [1024, 600],
    [390, 844],
  ]) {
    await tab.setViewportSize({ width, height })
    if (process.env.KINO_SCREENSHOT)
      await tab.screenshot({ path: '/tmp/kino-episode-' + width + '.jpg', animations: 'disabled' })
    const overflow = await tab.evaluate(() => document.documentElement.scrollHeight - innerHeight)
    assert(overflow <= 0, 'Episode overflow at ' + width + ': ' + overflow)
    // At fractional screen scales the image and its fade can round to different pixels.
    const inset = await tab
      .locator('.backdrop')
      .evaluate(
        (backdrop) =>
          backdrop.getBoundingClientRect().bottom -
          backdrop.querySelector('img')!.getBoundingClientRect().bottom,
      )
    assert(inset >= 1, 'Hero image reaches past its fade at ' + width)
  }
  await tab.setViewportSize({ width: 1280, height: 720 })
  await tab.locator('.series-link').click()
  await expect(cards).toHaveCount(5)
  await cards.nth(3).click()
  await tab.getByRole('link', { name: 'Play episode' }).click()
  const retry = tab.getByRole('button', { name: 'Retry with Auto' })
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(retry).toHaveAttribute('aria-busy', 'true')
  await expect(retry.locator('.spin')).toHaveCSS('opacity', '1')
  await expect(tab.locator('.seek-hint,.loading-screen')).toHaveCount(0)
  await expect(retry).toBeEnabled()
  assert.equal(attempts, 2)
  if (process.env.KINO_SCREENSHOT)
    await tab.screenshot({ path: '/tmp/kino-retry-check.jpg', animations: 'disabled' })
  await checkAutoplay(tab, media, false)
  await tab.close()
  console.log('Series containers, episode states, responsive details, track list and inline retry passed')
}

// Use the same short test pattern for each episode, with separate stream
// identities. Leave real viewer progress untouched.
export async function checkAutoplay(page: Page, source: Media, tv: boolean) {
  const items = [1, 2, 3].map((n) => ({
    ...source,
    title: 'Island',
    tmdb: 123,
    id: 'show-' + n,
    source_kind: 'series',
    season: n === 3 ? 2 : 1,
    episode: n === 3 ? 1 : n,
    episode_title: 'Part ' + n,
    position: 0,
    sheets: 0,
    cover: null,
    backdrop: null,
    audio: [],
    subtitles: n === 1 ? ['eng'] : [],
    duration: n === 1 ? 120 : 18,
    video: 'h264',
    container: 'mp4',
  }))
  const base = tv ? '**/api/tv/' : '**/api/'
  const headers = { 'access-control-allow-origin': '*' }
  let expire = false
  const opens: { player: string; position: number; previous?: string }[] = []
  const started: string[] = []
  const finished: string[] = []
  const actions: {
    media: string
    kind: string
    position: number
    value?: number
    nextEpisode?: number
    nextSeason?: number
  }[] = []
  function collect(media: string, events: typeof actions = []) {
    for (const e of events) {
      if (['skip_intro', 'next_episode', 'autoplay'].includes(e.kind)) actions.push({ ...e, media })
    }
  }
  const plan = (id: string) => ({
    stream: {
      id,
      job: id,
      mode: 'Direct play',
      duration: id === 'show-1' ? 120 : 18,
      segments:
        id === 'show-1' ? { intro: { start: 0, end: 30 }, credits: { start: 65, end: 90 } } : undefined,
      pipeline: { copy_video: true, copy_audio: true, video: 'h264', height: 720, container: 'mp4' },
    },
    offset: 0,
    options: [],
    url: id === 'show-1' ? '/segments.mp4' : '/pattern.mp4',
  })
  await page.route(base + 'library', (r) => r.fulfill({ headers, json: { items, busy: false } }))
  await page.route(base + 'play', (r) => {
    const body = r.request().postDataJSON()
    opens.push(body)
    const { media, events } = body
    collect(media, events)
    if (started.at(-1) !== media) started.push(media)
    return r.fulfill({ headers, json: plan(media) })
  })
  await page.route(base + 'heartbeat', (r) => {
    const { id, stop, position, events } = r.request().postDataJSON()
    collect(id, events)
    if (expire && !stop) {
      expire = false
      return r.fulfill({ status: 410, headers, json: { error: 'Playback session expired' } })
    }
    if (stop && position === (id === 'show-1' ? 120 : 18)) finished.push(id)
    return r.fulfill({ headers, json: plan(id) })
  })
  const bytes = readFileSync(process.env.KINO_MEDIA + '/../segments.mp4')
  await page.route('**/segments.mp4', (r) => {
    const from = Number(
      r
        .request()
        .headers()
        .range?.match(/bytes=(\d+)/)?.[1] ?? 0,
    )
    return r.fulfill({
      status: 206,
      headers: {
        ...headers,
        'accept-ranges': 'bytes',
        'content-range': 'bytes ' + from + '-' + (bytes.length - 1) + '/' + bytes.length,
      },
      contentType: 'video/mp4',
      body: bytes.subarray(from),
    })
  })
  await page.route('**/pattern.mp4', (r) =>
    r.fulfill({ headers, path: process.env.KINO_MEDIA + '/Films/Summer (2026).mp4' }),
  )
  try {
    if (tv) {
      await page.reload()
      await page.getByRole('button', { name: 'Series', exact: true }).click()
      await page.locator('.view .tile').first().click()
      await page.locator('.episodes button').first().click()
      await page.locator('.details [data-start]').click()
    } else {
      const origin = new URL(page.url()).origin
      await page.goto('about:blank')
      await page.goto(origin + '/#play/show-1')
      await expect(page).toHaveTitle('Island E1S1 - Kino')
    }
    const next = page.getByRole('button', { name: 'Next episode' })
    const video = page.locator('video')
    const intro = page.getByRole('button', { name: 'Skip intro' })
    await expect(intro).toBeVisible()
    const subtitles = page.getByRole('button', { name: 'Subtitles', exact: true })
    await expect(subtitles).toBeVisible()
    await expect(next).toHaveCount(0)
    const jump = (t: number) =>
      video.evaluate((v: HTMLVideoElement, t) => {
        v.currentTime = t
      }, t)
    if (tv) {
      await expect(intro).toBeFocused({ timeout: 7000 })
      await page.keyboard.press('Enter')
    } else {
      await page.keyboard.press('Space')
      await expect(video).toHaveJSProperty('paused', true)
      const slider = page.getByRole('slider', { name: 'Seek' })
      await slider.hover()
      const preview = page.locator('.timeline .thumbnail')
      await expect(preview).toHaveText(/^\d\d:\d\d$/)
      assert((await preview.boundingBox())!.width < 80, 'Time alone should fit in a compact preview')
      for (const layer of ['.seek-fill', '.seek-head']) {
        await expect(page.locator(layer)).toHaveCSS('transition-property', 'transform')
        await expect(page.locator(layer)).toHaveCSS('transition-timing-function', 'linear')
      }
      await intro.click()
      await expect(video).toHaveJSProperty('paused', true)
      await page.keyboard.press('Space')
    }
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThanOrEqual(28.9)
    await expect(intro).toHaveCount(0)
    const previous = opens.at(-1)!
    const count = opens.length
    expire = true
    const restart = page.locator('.playback-resume').getByRole('button', { name: 'Play', exact: true })
    await expect(restart).toBeFocused({ timeout: 7000 })
    await expect(restart).toHaveText('')
    await expect(restart).toHaveCSS('border-radius', '50%')
    await expect(restart.locator('svg')).toBeVisible()
    await expect(video).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText('Retry with Auto')).toHaveCount(0)
    assert.equal(opens.length, count)
    if (tv) await page.keyboard.press('Enter')
    else await restart.click()
    await expect(video).toHaveJSProperty('paused', false)
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThanOrEqual(28.9)
    assert.equal(opens.length, count + 1)
    assert.notEqual(opens.at(-1)?.player, previous.player)
    assert(!opens.at(-1)?.previous)
    assert(opens.at(-1)!.position >= 28.9)
    await jump(66)
    await expect(next).toBeVisible()
    await expect(next).not.toContainText('episode in')
    await jump(91)
    await expect(next).toHaveCount(0)
    assert.deepEqual(started, ['show-1'])
    await jump(102)
    await expect(next).toBeVisible()
    await expect(next).toContainText('episode in')
    await expect(next).toContainText('Part 2')
    const width = await next.evaluate((button) => button.getBoundingClientRect().width)
    await jump(114)
    await expect(next).toContainText(/episode in [1-6]s/)
    assert.equal(await next.evaluate((button) => button.getBoundingClientRect().width), width)
    const shade = page.locator('.episode-shade')
    await expect(shade).toBeHidden()
    const exiting = shade.evaluate(
      (el) =>
        new Promise<boolean>((resolve) => {
          const observer = new MutationObserver(() => {
            observer.disconnect()
            resolve(
              el
                .getAnimations()
                .some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => k.opacity === '1')),
            )
          })
          observer.observe(el, { attributeFilter: ['class'] })
          setTimeout(() => {
            observer.disconnect()
            resolve(false)
          }, 4000)
        }),
    )
    if (tv) {
      await expect(next).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(page.getByRole('button', { name: 'Cancel autoplay' })).toBeFocused()
      await page.keyboard.press('ArrowLeft')
      await expect(next).toBeFocused()
      await page.keyboard.press('Enter')
    } else {
      await page.getByRole('button', { name: 'Mute' }).click()
      await page.getByRole('button', { name: 'Fullscreen' }).click()
      await next.click()
    }
    assert(await exiting, 'The previous episode should fade out before switching')
    await expect(next).toContainText('S2 E1')
    await expect(subtitles).toHaveCount(0)
    await expect(shade).toHaveCSS('animation-name', 'reveal-frame')
    await expect(shade).toBeHidden()
    const controls = page.locator(tv ? '.player .controls' : '.player .transport')
    await expect(controls).toHaveCSS('opacity', '1', { timeout: 1000 })
    await expect(controls).toHaveCSS('opacity', '0', { timeout: 6000 })
    if (!tv) {
      await expect(page).toHaveTitle('Island E2S1 - Kino')
      await expect(video).toHaveJSProperty('volume', 0)
      assert(await page.evaluate(() => !!document.fullscreenElement))
      const screen = page.locator('.player .screen')
      await screen.tap()
      await expect(controls).toHaveCSS('opacity', '1')
      await expect(video).toHaveJSProperty('paused', false)
      await expect(screen).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
      await screen.tap()
      await expect(controls).toHaveCSS('opacity', '0', { timeout: 1000 })
      await expect(video).toHaveJSProperty('paused', false)
      await screen.tap()
      await expect(controls).toHaveCSS('opacity', '1')
      await page.getByRole('button', { name: 'Pause', exact: true }).tap()
      await expect(video).toHaveJSProperty('paused', true)
      await screen.tap({ position: { x: 80, y: 180 } })
      await expect(controls).toHaveCSS('opacity', '0', { timeout: 1000 })
      await screen.tap()
      await expect(controls).toHaveCSS('opacity', '1')
      await expect(video).toHaveJSProperty('paused', true)
      await page.getByRole('button', { name: 'Continue playback' }).tap()
      await expect(video).toHaveJSProperty('paused', false)
      await screen.click()
      await expect(video).toHaveJSProperty('paused', true)
      await page.keyboard.press('Space')
      await expect(video).toHaveJSProperty('paused', false)
    }
    await video.dispatchEvent('ended')
    await expect.poll(() => started).toEqual(['show-1', 'show-2', 'show-3'])
    await expect(next).toHaveCount(0)
    await expect(video).toHaveJSProperty('paused', false)
    await expect(shade).toBeHidden()
    await expect(controls).toHaveCSS('opacity', '0', { timeout: 500 })
    if (tv) await page.keyboard.press('ArrowRight')
    else await page.mouse.move(100, 100)
    await expect(controls).toHaveCSS('opacity', '1')
    await video.dispatchEvent('ended')
    await expect.poll(() => finished).toEqual(started)
    assert.deepEqual(
      actions.map((e) => [e.media, e.kind]),
      [
        ['show-1', 'skip_intro'],
        ['show-1', 'next_episode'],
        ['show-2', 'autoplay'],
      ],
    )
    const [skipped, selected, automatic] = actions
    assert(skipped.position < 22 && skipped.value === 29)
    assert(selected.position >= 102 && selected.position < 120)
    assert.deepEqual([selected.nextSeason, selected.nextEpisode], [1, 2])
    assert.deepEqual([automatic.position, automatic.nextSeason, automatic.nextEpisode], [18, 2, 1])
    await expect(video).toHaveCount(0)
    if (tv) await expect(page.locator('nav [aria-current]')).toHaveText('Series')
    else {
      await expect(page).toHaveURL(/#series$/)
      await expect(page).toHaveTitle('Kino')
      await page.goto(page.url().split('#')[0] + '#play/show-1')
      await expect(intro).toBeVisible()
      await jump(66)
      await page.getByRole('button', { name: 'Cancel autoplay' }).click()
      await expect(next).toHaveCount(0)
      await video.dispatchEvent('ended')
      await expect(page).toHaveURL(/#series\/tmdb-123$/)
      assert.equal(actions.length, 3, 'Cancelled autoplay must not record a destination')
    }
  } finally {
    for (const path of [
      base + 'library',
      base + 'play',
      base + 'heartbeat',
      '**/pattern.mp4',
      '**/segments.mp4',
    ])
      await page.unroute(path)
  }
  console.log('Episode advance, season boundary and finale passed on ' + (tv ? 'TV' : 'web'))
}
