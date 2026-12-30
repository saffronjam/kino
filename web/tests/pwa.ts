import { expect, type Browser, type Page } from '@playwright/test'
import { strict as assert } from 'node:assert'

// Request interception disables Chromium's HTTP cache. Use an unrouted
// context and measure transferred bytes, not just resource request events.
export async function checkArtwork(page: Page, origin: string) {
  const tab = await page
    .context()
    .browser()!
    .newPage({ storageState: await page.context().storageState() })
  try {
    // The tile's ResizeObserver chooses its URL after the first layout.
    const covers = tab.locator('.mosaic-photo img[src]')
    async function transfers() {
      await expect(covers).toHaveCount(2)
      return covers.evaluateAll(async (images) => {
        await Promise.all(images.map((el) => (el as HTMLImageElement).decode()))
        return images.map((el) => {
          const src = (el as HTMLImageElement).src
          const entry = performance.getEntriesByName(src)[0] as PerformanceResourceTiming
          return { src, bytes: entry.transferSize }
        })
      })
    }
    await tab.goto(origin + '/#home')
    const first = await transfers()
    assert(first.every(({ bytes }) => bytes > 300))
    await tab.reload()
    assert.deepEqual(
      await transfers(),
      first.map(({ src }) => ({ src, bytes: 0 })),
    )
    await tab.context().clearCookies()
    const status = await tab.evaluate(async (src) => (await fetch(src)).status, first[0].src)
    assert.equal(status, 401)
    console.log('Private artwork reused on reload and unavailable without a session cookie')
  } finally {
    await tab.close()
  }
}

export async function checkInstall(browser: Browser, origin: string) {
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  })
  try {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    await page.goto(origin)
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration())?.active,
      undefined,
      { timeout: 5000 },
    )
    const manifest = await cdp.send('Page.getAppManifest')
    assert.deepEqual(manifest.errors, [])
    const data = JSON.parse(manifest.data!)
    assert.equal(data.display, 'standalone')
    assert.equal(data.start_url, '/')
    for (const size of [192, 512]) {
      const icon = data.icons.find((i: { sizes: string }) => i.sizes === size + 'x' + size)
      const image = await page.evaluate(async (src) => {
        const image = new Image()
        image.src = src
        await image.decode()
        return [image.naturalWidth, image.naturalHeight]
      }, icon.src)
      assert.deepEqual(image, [size, size])
    }
    assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, [])
    await page.reload()
    await page.context().setOffline(true)
    await page.reload()
    await expect(page.getByText('Kino is offline')).toBeVisible()
    assert.deepEqual(await page.evaluate(() => caches.keys()), [])
    await page.context().setOffline(false)
    await page.getByText('Try again').click()
    await expect(page.getByText('Kino is offline')).toHaveCount(0)
    console.log('PWA manifest, icons, offline launch and reconnect passed')
  } finally {
    await page.close()
  }
}

// Feed an actual TV QR image into a camera stream without accessing a camera.
export async function checkScanner(viewer: Page, origin: string, png: Buffer, code: string) {
  const phone = await viewer
    .context()
    .browser()!
    .newPage({
      storageState: await viewer.context().storageState(),
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    })
  let approvals = 0
  phone.on('request', (r) => {
    if (r.url() === origin + '/api/pair') approvals++
  })
  try {
    await phone.goto(origin + '/#account')
    const modal = phone.getByRole('dialog', { name: 'Account' })
    await modal.getByRole('button', { name: 'Connect a TV' }).click()
    const scan = modal.getByRole('button', { name: 'Scan QR code' })
    await phone.evaluate(
      async (url) => {
        const qr = new Image()
        qr.src = url
        await qr.decode()
        navigator.mediaDevices.getUserMedia = async () => {
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = qr.width
          const camera = canvas.captureStream(10)
          const track = camera.getVideoTracks()[0]
          const draw = () => {
            canvas.getContext('2d')!.drawImage(qr, 0, 0)
            if (track.readyState === 'live') requestAnimationFrame(draw)
          }
          draw()
          Object.assign(window, { cameraTrack: track })
          return camera
        }
      },
      'data:image/png;base64,' + png.toString('base64'),
    )
    await scan.click()
    await expect(modal.getByLabel('TV code')).toHaveValue(code)
    await expect(modal.getByRole('button', { name: 'Approve TV' })).toBeEnabled()
    assert.equal(await phone.evaluate(() => Reflect.get(window, 'cameraTrack').readyState), 'ended')
    assert.equal(approvals, 0)
    await phone.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('Denied', 'NotAllowedError')
      }
    })
    await scan.click()
    await expect(modal.getByRole('alert')).toContainText('Camera unavailable')
    await expect(modal.getByLabel('TV code')).toHaveValue(code)
    console.log('Mobile scan, explicit approval, camera cleanup and manual fallback passed')
  } finally {
    await phone.close()
  }
}
