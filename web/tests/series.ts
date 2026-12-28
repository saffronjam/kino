import { expect, type Page } from '@playwright/test'
import { strict as assert } from 'node:assert'
import type { Media } from '../src/api'

// Use a second tab so the playback and admin test sessions remain untouched.
export async function checkSeries(page: Page, origin: string, media: Media) {
  const tab = await page
    .context()
    .browser()!
    .newPage({ storageState: await page.context().storageState() })
  const items = [
    'First light',
    'The long way home',
    'Nightfall',
    'The Happiness of All Mankind',
    'The crossing',
  ].map((name, i) => ({
    ...media,
    id: 'episode-' + i,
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
  const urls = ['/api/library', '/api/assets/episode-*/cover.jpg', '/api/play']
  await tab.route(origin + urls[0], (route) => route.fulfill({ json: { items, busy: false } }))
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
  await expect(tab.locator('.view-play')).toHaveCount(0)
  await container.click()
  const cards = tab.locator('.episode-card')
  await expect(cards).toHaveCount(5)
  await expect(cards.first()).toContainText('Watched')
  await expect(cards.nth(1)).toContainText('In progress')
  await expect(cards.nth(2)).toContainText('Unwatched')
  if (process.env.KINO_SCREENSHOT)
    await tab.screenshot({ path: '/tmp/kino-episodes-check.jpg', animations: 'disabled' })
  await cards.nth(3).click()
  await expect(tab.locator('.feature h1')).toHaveText(items[3].episode_title)
  await expect(tab.locator('.series-link')).toHaveText('Island')
  await expect(tab.locator('.episode-grid,.mosaic-grid')).toHaveCount(0)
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
