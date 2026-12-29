import { expect, type Page, type Route } from '@playwright/test'
import { strict as assert } from 'node:assert'
import { chmodSync, copyFileSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import type { Library } from '../src/api'

const options = { timeout: 20000, intervals: [100, 250, 500] }
function fixture(page: Page, url: string) {
  const post = async (data: object, status = 200) => {
    const response = await page.request.post(url + '/api/admin', { headers: { Origin: url }, data })
    assert.equal(response.status(), status)
    return response.json()
  }
  const library = async (): Promise<Library> => (await page.request.get(url + '/api/library')).json()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  return { post, library, button }
}
const films = { path: 'Films', kind: 'movies' }
const shows = { path: 'Shows/Island', kind: 'series' }

export async function setupSources(page: Page, url: string, work: string) {
  const { post, library, button } = fixture(page, url)
  const root = work + '/media'
  symlinkSync(work, root + '/outside')
  assert.deepEqual((await post({})).sources, [])
  assert.deepEqual((await library()).items, [])
  assert.deepEqual((await post({ action: 'folders' })).folders, ['Films', 'Shows'])
  for (const id of ['../', '/etc', 'outside', 'Shows/..', 'Films/Summer (2026).mp4'])
    await post({ action: 'folders', id }, 400)
  for (const paths of [
    ['Shows', 'Shows/Island'],
    ['Shows/Island', 'Shows'],
    ['Films', 'Films'],
    ['', 'Shows'],
    ['outside'],
    ['../'],
  ])
    await post({ action: 'sources', value: paths.map((path) => ({ path, kind: 'movies' })) }, 400)
  await post({ action: 'sources', value: null }, 400)
  await post({ action: 'sources', value: [{ path: 'Shows', kind: 'invalid' }] }, 400)
  const dialog = page.getByRole('dialog', { name: 'Add folder' })
  await page.goto(url + '/#home')
  await button('Set up library sources').click()
  await expect(page).toHaveURL(url + '/#admin/sources')
  const sources = page.getByRole('table', { name: 'Library sources' })
  await expect(sources).toContainText('No folders added')
  await expect(sources.getByRole('columnheader')).toHaveText(['Health', 'Folder', 'Type', 'Actions'])
  const rail = page.locator('.admin-rail')
  const warning = rail.getByRole('img', { name: 'Source health warning' })
  await expect(warning).toHaveCount(0)
  await expect(rail.getByRole('link').nth(1)).toHaveText('Back to library')
  await expect(rail.getByRole('link', { name: 'Back to library' })).toHaveAttribute('href', '#home')
  await expect(rail.locator('.build-version')).toHaveText(process.env.KINO_VERSION || 'local')
  await expect(rail.locator('[aria-current="page"]')).toHaveText('Library sources')
  await expect(page.getByText('Administration', { exact: true })).toHaveCount(0)
  const heading = page.locator('.table-heading')
  await expect(heading.getByRole('heading')).toHaveCSS('margin-bottom', '0px')
  await expect(dialog).toHaveCount(0)
  await button('Add folder').click()
  const currentPath = dialog.getByRole('navigation', { name: 'Folder path' })
  await expect(currentPath).toHaveText('/')
  const rootPosition = () =>
    currentPath.locator('.folder-crumbs > :first-child').evaluate((el) => el.getBoundingClientRect().left)
  const initialPosition = await rootPosition()
  await expect(dialog).not.toContainText('Includes all subfolders')
  const types = dialog.getByRole('group', { name: 'Library type' })
  const chipPosition = () =>
    types.evaluate((el) => {
      const chip = getComputedStyle(el, '::before')
      return new DOMMatrix(chip.transform).m41
    })
  assert.equal(await chipPosition(), 0)
  await types.getByRole('button', { name: 'Series' }).click()
  await expect.poll(chipPosition).toBeGreaterThan(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await types.getByRole('button', { name: 'Movies' }).click()
  assert.equal(await chipPosition(), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const gate = Promise.withResolvers<void>()
  const holdFolders = async (route: Route) => {
    if (route.request().postDataJSON().action === 'folders') await gate.promise
    await route.continue()
  }
  await page.route('**/api/admin', holdFolders)
  try {
    await button('Films').click()
    await expect(currentPath).toHaveText('/Films')
    assert.equal(await rootPosition(), initialPosition)
    await expect(button('Use folder')).toBeDisabled()
    await expect(button('Use folder')).toHaveCSS('opacity', '1')
  } finally {
    gate.resolve()
  }
  await expect(button('Use folder')).toBeEnabled()
  await page.unroute('**/api/admin', holdFolders)
  await expect(dialog.locator('.folder-children')).toBeEmpty()
  await button('Use folder').click()
  await expect(page.getByRole('cell', { name: '/Films', exact: true })).toBeVisible()
  await expect(button('Save and scan')).toHaveCount(0)
  assert.deepEqual((await post({})).sources, [films])
  assert.deepEqual(await library(), { items: [], busy: false, sourceKinds: ['movies'] })
  await button('Remove').click()
  await expect(page.getByText('No folders added')).toBeVisible()
  assert.deepEqual((await post({})).sources, [])
  await page.goto(url + '/#admin/jobs')
  await expect(page.getByRole('table', { name: 'Library jobs' })).toContainText('No folders to scan')
  await page.goto(url + '/#admin/review')
  await expect(page.getByRole('table', { name: 'Review queue' })).toContainText('No files need review')
  async function addFromTab(kind: string) {
    await page.goto(url + '/#' + kind.toLowerCase())
    await expect(page.getByText('No source exists')).toBeVisible()
    await button('Add folder').click()
    await expect(page.locator('.view-head h1')).toHaveText(kind)
    await expect(dialog).toHaveCSS('animation-name', 'open-dialog')
    await expect(dialog.getByRole('button', { name: kind, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page).toHaveURL(url + '/#' + kind.toLowerCase())
  }
  await addFromTab('Movies')
  await page.keyboard.press('Escape')
  await expect(button('Add folder')).toBeFocused()
  for (let i = 1; i <= 100; i++) mkdirSync(root + '/Shows/Title ' + String(i).padStart(3, '0'))
  mkdirSync(root + '/Shows/Title 100/Documentary collection')
  await page.setViewportSize({ width: 390, height: 844 })
  await addFromTab('Series')
  await button('Shows').click()
  await button('Title 100').scrollIntoViewIfNeeded()
  await expect(button('Use folder')).toBeInViewport()
  await button('Title 100').click()
  await expect(currentPath).toHaveText('/Shows/Title 100')
  await button('Documentary collection').click()
  const trail = currentPath.locator('.folder-path')
  assert(
    await trail.evaluate(
      (el) =>
        el.scrollLeft > 0 &&
        el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 &&
        el.scrollHeight === el.clientHeight,
    ),
  )
  const parent = currentPath.getByRole('button', { name: 'Title 100' })
  await parent.hover()
  const edge = () => trail.evaluate((el) => getComputedStyle(el).maskImage)
  const faded = await edge()
  assert.notEqual(faded, 'none')
  await page.mouse.down()
  await expect(parent).toBeFocused()
  assert.equal(await edge(), faded)
  await page.mouse.up()
  await expect(currentPath).toHaveText('/Shows/Title 100')
  const moving = () => trail.locator('.folder-crumbs').evaluate((el) => el.getAnimations().length > 0)
  assert(await moving())
  await expect.poll(moving).toBe(false)
  await expect(trail).not.toHaveAttribute('data-scrolled')
  await button('Up one folder').click()
  await expect(button('Island')).toBeInViewport()
  await button('Island').click()
  await expect(currentPath).toHaveText('/Shows/Island')
  await currentPath.getByRole('button', { name: 'Shows' }).click()
  await expect(currentPath).toHaveText('/Shows')
  await currentPath.getByRole('button', { name: 'Media root' }).click()
  await expect(currentPath).toHaveText('/')
  await button('Shows').click()
  await button('Island').click()
  await expect(currentPath.locator('[aria-current="location"]')).toHaveText('Island')
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.deepEqual((await post({})).sources, [])
  await button('Use folder').click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(url + '/#series')
  await expect(page.getByText('No source exists')).toHaveCount(0)
  await expect(page.getByText('No titles found')).toBeVisible()
  assert.deepEqual((await post({})).sources, [shows])
  assert.deepEqual(await library(), { items: [], busy: false, sourceKinds: ['series'] })
  await post({ action: 'add-source', value: { path: 'Shows', kind: 'series' } }, 400)
  await post({ action: 'add-source', value: { path: 'outside', kind: 'movies' } }, 400)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1440, height: 940 })
  await addFromTab('Movies')
  await button('Shows').click()
  await expect(button('Use folder')).toBeDisabled()
  await button('Up one folder').click()
  await button('Films').click()
  await button('Use folder').click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(url + '/#movies')
  await expect(page.getByText('No titles found')).toBeVisible()
  assert.deepEqual((await post({})).sources, [shows, films])
  assert.deepEqual((await library()).items, [])
  assert.equal((await library()).busy, false)
  await page.getByRole('link', { name: 'View library jobs' }).click()
  await expect(button('Scan entire library')).toBeVisible()
  await page.goto(url + '/#admin/sources')
  const scanFolder = async (path: string) => {
    const row = page
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: '/' + path, exact: true }) })
    const scan = row.getByRole('button', { name: 'Scan', exact: true })
    await scan.click()
    await expect(scan).toHaveAttribute('aria-busy', 'true')
    await expect.poll(async () => (await library()).busy, options).toBe(false)
    return (await library()).items
  }
  for (const id of [undefined, '', 'Shows', 'Films/..', 'outside'])
    await post({ action: 'scan-source', id }, 400)
  // Root bypasses mode bits. Run the permission scenario as an ordinary user.
  const blocked = process.getuid?.() === 0 ? [] : ['Season 06', 'Season 07']
  const folder = (name: string) => root + '/' + shows.path + '/' + name
  for (const name of blocked) mkdirSync(folder(name), { mode: 0 })
  const first = await scanFolder(shows.path)
  assert.deepEqual(
    first.map((m) => m.title),
    ['Island'],
  )
  const both = await scanFolder(films.path)
  assert.equal(both.length, 2)
  assert(both.some((m) => m.id === first[0].id))
  await expect(
    sources.locator('td:first-child').getByRole('button', { name: 'Healthy for /Films' }),
  ).toBeVisible()
  if (blocked.length) {
    try {
      await page.goto(url + '/#admin/jobs')
      await page.reload()
      await expect(warning).toBeVisible(options)
      await rail.getByRole('link', { name: 'Library sources' }).click()
      await expect(warning).toBeVisible()
      await expect(page.locator('body [title], body svg title, [role="tooltip"]')).toHaveCount(0)
      await button('View issues for /Shows/Island').click()
      const report = page.getByRole('dialog', { name: 'Source health' })
      await expect(report.getByRole('listitem')).toHaveCount(2)
      for (const name of blocked) {
        await expect(report.getByRole('listitem').filter({ hasText: '/Shows/Island/' + name })).toContainText(
          'Permission denied',
        )
      }
    } finally {
      for (const name of blocked) chmodSync(folder(name), 0o755)
    }
    await expect(page.getByText('No issues found')).toBeVisible(options)
    await expect(warning).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(button('Healthy for /Shows/Island')).toBeFocused()
    console.log('Source permissions isolated and live recovery passed')
  }
  assert.deepEqual((await post({})).review, [])
  await page.goto(url + '/#movies')
  await expect(page.getByText('Summer', { exact: true })).toBeVisible(options)
  console.log('Explicit sources, folder boundaries, tab shortcuts and animated picker passed')
}

export async function checkSources(page: Page, url: string, work: string) {
  const { post, library, button } = fixture(page, url)
  const root = work + '/media'
  const original = (await library()).items
  const progress = original.find((m) => m.position > 0)!
  assert(progress)
  mkdirSync(root + '/Extra')
  const extra = { path: 'Extra', kind: 'movies' }
  await post({ action: 'sources', value: [extra] })
  await page.goto(url + '/#movies')
  await expect(page.getByText('No titles found')).toBeVisible()
  await expect(button('Add folder')).toHaveCount(0)
  assert.deepEqual((await post({})).review, [])
  // An old path must leave the queue even if it had a real issue before the move.
  const broken = 'Extra/Broken.mkv'
  writeFileSync(root + '/' + broken, 'invalid video')
  await post({ action: 'scan' })
  await expect.poll(async () => (await post({})).review[0]?.[1], options).toBe(broken)
  await expect.poll(async () => (await library()).busy, options).toBe(false)
  await page.goto(url + '/#admin/review')
  const badge = page.getByRole('link', { name: 'Review queue' }).locator('.count')
  await expect(badge).toHaveText('1')
  await expect(page.getByRole('cell', { name: broken })).toBeVisible()
  renameSync(root + '/' + broken, work + '/moved.mkv')
  await post({ action: 'scan' })
  await expect.poll(async () => (await post({})).review, options).toEqual([])
  await expect(page.getByRole('table', { name: 'Review queue' })).toContainText(
    'No files need review',
    options,
  )
  await expect(badge).toHaveCount(0)
  console.log('Moved files disappear from the review queue and badge')
  copyFileSync(root + '/Films/Summer (2026).mp4', root + '/Extra/[Group] Island - 001 - Pilot [1080p].mp4')
  await post({ action: 'scan' })
  await expect.poll(async () => (await library()).items.length, options).toBe(1)
  await expect.poll(async () => (await library()).busy, options).toBe(false)
  const [before] = (await library()).items
  assert.equal(before.episode, null)
  await page.goto(url + '/#admin/sources')
  await button('Edit').click()
  await page.locator('.folder-types').getByRole('button', { name: 'Series' }).click()
  await button('Use folder').click()
  await expect(page.getByRole('cell', { name: 'Series' })).toBeVisible()
  assert.deepEqual(await library(), { items: [], busy: false, sourceKinds: ['series'] })
  await post({ action: 'scan' })
  await expect.poll(async () => (await library()).items[0]?.episode_title, options).toBe('Pilot')
  await expect.poll(async () => (await library()).busy, options).toBe(false)
  const [after] = (await library()).items
  assert.equal(after.id, before.id)
  assert.equal(after.episode, 1)
  assert.equal(after.source_kind, 'series')
  await button('Remove').click()
  await expect(page.getByText('No folders added')).toBeVisible()
  assert.equal((await library()).busy, false)
  await expect.poll(async () => (await library()).sourceKinds, options).toEqual([])
  assert.deepEqual((await library()).items, [])
  await post({ action: 'scan' })
  await page.goto(url + '/#series')
  await expect(page.getByText('No source exists')).toBeVisible()
  assert.deepEqual((await library()).items, [])
  await post({ action: 'sources', value: [films, shows] })
  await post({ action: 'scan' })
  await expect
    .poll(async () => (await library()).items.find((m) => m.id === progress.id)?.position, options)
    .toBe(progress.position)
  console.log('Empty folder, reclassification, last source removal and retained progress passed')
}
