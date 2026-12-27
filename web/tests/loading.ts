import { expect, type Browser } from '@playwright/test'

// Hold the initial requests independently and deliver exactly one event at a time.
export async function checkLoading(browser: Browser, url: string) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const config = Promise.withResolvers<void>()
  const library = Promise.withResolvers<void>()
  let failure = true
  const worker = { id: 'one', name: 'studio', inventory: { devices: [] }, policy: { limit: 2 } }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/session')
      return route.fulfill({ json: { account: { user: { name: 'Tester', admin: true }, prefs: {} } } })
    if (path === '/api/admin') {
      await config.promise
      return route.fulfill({ json: { workers: [worker], review: [] } })
    }
    if (path === '/api/library') {
      await library.promise
      if (failure) return route.fulfill({ status: 503, json: { error: 'Library unavailable' } })
      return route.fulfill({ json: { items: [], busy: false } })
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
  const sample = (time: number, workers = {}, server = usage) =>
    page.evaluate(
      (data) => {
        window.dispatchEvent(new CustomEvent('snapshot', { detail: data }))
      },
      JSON.stringify({ time, server, workers, sessions: [] }),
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
    await expect(page.locator('.live-status')).toHaveText('Live')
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
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('snapshot'))
    })
    await expect(page.locator('.live-status')).toHaveText('Reconnecting')
    await expect(page.locator('.skeleton')).toHaveCount(0)
    await page.goto(url + '/#home')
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
    config.resolve()
    library.resolve()
    await page.close()
  }
}
