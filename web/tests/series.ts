import { expect, type Page } from '@playwright/test'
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
    await expect(tab.locator('.admin')).toHaveCSS('animation-name', 'library-in')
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
  await tab.close()
  console.log('Series containers, episode states, responsive details, track list and inline retry passed')
}
