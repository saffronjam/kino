import { expect, type Page } from '@playwright/test'
import { strict as assert } from 'node:assert'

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
