import { expect, type Browser } from '@playwright/test'

// Hold the initial requests independently and deliver exactly one event at a time.
export async function checkLoading(browser: Browser, url: string) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const config = Promise.withResolvers<void>()
  const library = Promise.withResolvers<void>()
  const pause = Promise.withResolvers<void>()
  const requests: boolean[] = []
  const cancelled: string[] = []
  let failure = true
  const worker = { id: 'one', name: 'studio', inventory: { devices: [] }, policy: { limit: 2 } }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/session')
      return route.fulfill({ json: { account: { user: { name: 'Tester', admin: true }, prefs: {} } } })
    if (path === '/api/admin') {
      await config.promise
      const { action, value, id } = route.request().postDataJSON()
      if (action === 'cancel-job') {
        cancelled.push(id)
        if (cancelled.length === 1) return route.fulfill({ status: 400, json: { error: 'Job finished' } })
      }
      if (action === 'pause') {
        requests.push(value)
        await pause.promise
        if (requests.length > 2) return route.fulfill({ status: 409, json: { error: 'Job finished' } })
      }
      return route.fulfill({
        json: { workers: [worker], review: [], sources: [{ path: 'Films', kind: 'movies' }] },
      })
    }
    if (path === '/api/library') {
      await library.promise
      if (failure) return route.fulfill({ status: 503, json: { error: 'Library unavailable' } })
      return route.fulfill({ json: { items: [], busy: false, sourceKinds: ['movies'] } })
    }
    await route.abort()
  })
  await page.addInitScript(() => {
    class Events {
      static CLOSED = 2
      readyState = 0
      onmessage?: (event: MessageEvent) => void
      onerror?: () => void
      constructor() {
        window.addEventListener('snapshot', this.receive)
      }
      receive = (e: Event) => {
        const data = (e as CustomEvent).detail
        if (data) this.onmessage?.(new MessageEvent('message', { data }))
        else this.onerror?.()
      }
      close() {
        window.removeEventListener('snapshot', this.receive)
      }
    }
    Object.defineProperty(window, 'EventSource', { value: Events })
  })
  const usage = { total: 16e9, memory: 4e9, sent: 0, received: 0, read: 0, cpu: 8, gpu: [] }
  const sample = (time: number, workers = {}, server = usage, job?: object) =>
    page.evaluate(
      (data) => {
        window.dispatchEvent(new CustomEvent('snapshot', { detail: data }))
      },
      JSON.stringify({ time, server, workers, sessions: [], job }),
    )
  try {
    await page.goto(url + '/#admin/performance')
    const cpu = page.getByRole('region', { name: 'CPU utilization' })
    const network = page.getByRole('region', { name: 'Network throughput' })
    await expect(cpu.locator('.gridline')).toHaveCount(5)
    await expect(cpu.locator('.legend .skeleton')).toHaveCount(3)
    const box = await cpu.boundingBox()
    await expect(network.locator('.plot path')).toHaveCount(0)
    await page.getByRole('combobox', { name: 'Time range' }).click()
    await page.getByRole('option', { name: '1 min', exact: true }).click()
    await sample(100, {}, { ...usage, total: 0 })
    await expect(page.getByText('Live', { exact: true })).toHaveCount(0)
    await expect(cpu.locator('.legend .skeleton')).toHaveCount(3)
    await sample(102)
    await expect(cpu.locator('.legend')).toContainText('8.0')
    await expect(cpu.locator('.latest-point')).toHaveCount(1)
    await expect(network.locator('.legend .skeleton')).toHaveCount(6)
    await sample(104)
    await expect(network.locator('.legend')).toContainText('0.0')
    await expect(network.locator('.plot path')).toHaveCount(0)
    await expect(cpu.locator('.plot path')).toHaveCount(2)
    expect(await cpu.boundingBox()).toEqual(box)
    await sample(106, {}, { ...usage, sent: 1e6 })
    await expect(network.locator('.plot path')).toHaveCount(4)
    await expect(network.locator('.legend')).toContainText('4.0')
    await network.locator('.plot').press('ArrowLeft')
    await expect(network.locator('.legend time')).toBeVisible()
    await expect(network.locator('.crosshair > div')).toHaveCount(0)
    await network.locator('.plot').press('Escape')
    await expect(network.locator('.legend time')).toHaveCount(0)
    await page.goto(url + '/#admin/activity')
    await expect(page.getByText('Nothing playing')).toBeVisible()
    await expect(page.locator('.admin-box .skeleton').first()).toBeVisible()
    await page.goto(url + '/#admin/workers')
    await expect(page.locator('.worker .skeleton').first()).toBeVisible()
    await page.goto(url + '/#admin/compatibility')
    await expect(page.locator('.codec-row .skeleton').first()).toBeVisible()
    config.resolve()
    await expect(page.locator('.worker .status-chip')).toHaveText('Offline')
    await page.goto(url + '/#admin/performance')
    await page.getByRole('combobox', { name: 'Metrics source' }).click()
    await page.getByRole('option', { name: /studio/ }).click()
    await expect(page.getByText('studio is offline')).toBeVisible()
    await sample(108, { one: { usage: { ...usage, gpu: [{ id: 'gpu', encode: 0, decode: null }] } } })
    const gpu = page.getByRole('region', { name: 'GPU utilization' })
    await expect(gpu.locator('.legend')).toContainText('0.0')
    await expect(gpu.locator('.legend')).toContainText('—')
    await expect(network.locator('.legend .skeleton')).toHaveCount(6)
    await page.goto(url + '/#admin/jobs')
    const snapshot = (time: number, paused: boolean, pause_requested = paused) =>
      sample(time, {}, usage, {
        id: 'active',
        action: 'refresh',
        queued: [{ id: 'waiting', action: { source: 'Films' } }],
        stage: 'Generate seek previews',
        running: true,
        paused,
        pause_requested,
        total: 1,
        done: 0,
      })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const refresh = button('Refresh metadata and previews')
    await snapshot(110, false)
    const queued = page.getByRole('row').filter({ hasText: 'Queued' })
    await expect(queued).toContainText('Scan folder')
    await expect(queued).toContainText('/Films')
    await expect(button('Cancel')).toHaveCount(2)
    await button('Pause').click()
    await expect(button('Pausing…')).toBeDisabled({ timeout: 500 })
    await snapshot(112, false)
    await expect(button('Pausing…')).toBeDisabled()
    pause.resolve()
    await snapshot(114, false, true)
    await expect(button('Pausing…')).toBeDisabled()
    await snapshot(116, true)
    await expect(page.getByText('Paused', { exact: true })).toBeVisible()
    await expect(refresh).toBeDisabled()
    await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'none')
    await button('Resume').click()
    await expect(button('Resuming…')).toBeDisabled({ timeout: 500 })
    await snapshot(118, false)
    await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'spin')
    await button('Pause').click()
    await expect(page.getByRole('alert')).toHaveText('Job finished')
    await expect(button('Pause')).toBeEnabled()
    expect(requests).toEqual([true, false, true])
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('snapshot'))
    })
    const warning = page.getByText('Reconnecting to live updates…')
    await expect(warning).toBeVisible()
    await expect(page.locator('.skeleton')).toHaveCount(0)
    await snapshot(120, false)
    await expect(warning).toHaveCount(0)
    const remove = queued.getByRole('button', { name: 'Cancel', exact: true })
    await remove.click()
    await expect(page.getByRole('alert')).toHaveText('Job finished')
    await expect(remove).toBeEnabled()
    await remove.click()
    await expect(queued.getByRole('button', { name: 'Cancelling…' })).toBeDisabled()
    await snapshot(122, true)
    await page.setViewportSize({ width: 390, height: 800 })
    const active = page.getByRole('row').filter({ hasText: 'Generate seek previews' })
    await active.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(active.getByRole('button', { name: 'Cancelling…' })).toBeDisabled()
    await expect(button('Resume')).toBeDisabled()
    await expect.poll(() => cancelled).toEqual(['waiting', 'waiting', 'active'])
    await sample(124, {}, usage, { running: false, queued: [] })
    await expect(page.getByText('No active jobs')).toBeVisible()
    await expect(refresh).toBeEnabled()
    const menu = page.getByRole('button', { name: 'Open menu' })
    await menu.click()
    await page.getByRole('link', { name: 'Activity', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible()
    await expect(menu).toHaveAttribute('aria-expanded', 'false')
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.goto(url + '/#home')
    await expect(page.locator('main.library-content')).toBeVisible()
    await expect(page.locator('.mosaic-grid')).toHaveCount(0, { timeout: 100 })
    await expect(page.locator('.mosaic-grid .skeleton').first()).toBeVisible()
    await expect(page.locator('.empty')).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.mosaic-grid .skeleton').first()).toHaveCSS('animation-name', 'none')
    library.resolve()
    await expect(page.getByRole('alert')).toHaveText('Library unavailable')
    failure = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Your library is empty')).toBeVisible()
    await expect(page.locator('.skeleton')).toHaveCount(0)
    expect(errors).toEqual([])
    console.log('Progressive measurements, loading states, disconnect and library retry passed')
  } finally {
    pause.resolve()
    config.resolve()
    library.resolve()
    await page.close()
  }
}
