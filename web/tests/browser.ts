import { chromium, expect, type Page } from '@playwright/test'
import { readFileSync, unlinkSync } from 'node:fs'
import type { Media } from '../src/api'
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
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (m) => {
  if (m.type() === 'error') console.log(m.text().replace(/#\w+\/[\w-]+/g, '#redacted'))
})
const btn = (name: string) => page.getByRole('button', { name, exact: true })
async function request(path: string, body: object, expected = 200) {
  const result = await page.request.post(url + '/api/' + path, { headers: { Origin: url }, data: body })
  assert.equal(result.status(), expected, path + ' ' + result.status())
  return result.json()
}
const admin = (action = '', id = '', value?: unknown) => request('admin', { action, id, value })
async function until(test: () => Promise<boolean>, why: string) {
  for (let i = 0; i < 80; i++) {
    if (await test()) return
    await page.waitForTimeout(300)
  }
  throw Error(why)
}
try {
  const invite = readFileSync(work + '/url', 'utf8').trim()
  await page.goto(invite)
  await page.getByLabel('Username').fill('emil')
  await btn('Create passkey').click()
  await expect(btn('Profile')).toBeVisible()
  await request('start', { token: invite.split('/').pop(), name: 'other' }, 400)
  assert.equal(
    (
      await page.request.post(url + '/api/admin', { headers: { Origin: 'https://other.invalid' }, data: {} })
    ).status(),
    403,
  )
  console.log('Bootstrap, invitation reuse and origin checks passed')
  await btn('Profile').click()
  await btn('Sign out').click()
  await btn('Sign in with passkey').click()
  await expect(btn('Profile')).toBeVisible()
  await expect(page.locator('main').getByText('Summer', { exact: true })).toBeVisible()
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-library.jpg' })
  await btn('Profile').click()
  await btn('Preferences').click()
  await btn('Save preferences').click()
  const library = async (): Promise<{ items: Media[]; busy: boolean }> =>
    (await page.request.get(url + '/api/library')).json()
  await until(async () => !(await library()).busy, 'Library scan stalled')
  const media = (await library()).items
  const movie = media.find((m) => m.title === 'Summer')!
  const episode = media.find((m) => m.title === 'Island')!
  assert.equal(movie.subtitles[0], 'sv')
  assert.equal(episode.subtitles[0], 'en · track 2')
  const asset = (m: Media, name: string) => page.request.get(url + '/api/assets/' + m.id + '/' + name)
  for (const m of [movie, episode]) {
    assert.equal(m.sheets, 1)
    assert((await (await asset(m, 'sub0.vtt')).text()).includes('My test subtitle'))
    assert((await (await asset(m, 'sheet1.jpg')).body()).length > 1000)
  }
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
  const direct = await request('play', { ...play, direct: true })
  assert.equal(direct.stream.mode, 'Direct play')
  assert.equal(direct.stream.pipeline.encoder, '')
  assert.equal(direct.stream.pipeline.video, 'h264')
  await request('play', { ...play, direct: true, audio: 40 }, 400)
  const range = await page.request.get(url + direct.url, { headers: { Range: 'bytes=42-95' } })
  assert.equal(range.status(), 206)
  assert.equal((await range.body()).length, 54)
  const viewer = await browser.newPage()
  await passkeyDevice(viewer)
  await viewer.goto((await admin('invite')).link)
  await viewer.getByLabel('Username').fill('viewer')
  await viewer.getByRole('button', { name: 'Create passkey' }).click()
  await expect(viewer.getByRole('button', { name: 'Profile' })).toBeVisible()
  const viewerPost = (path: string, data = {}) =>
    viewer.request.post(url + '/api/' + path, { headers: { Origin: url }, data })
  assert.equal((await viewerPost('admin')).status(), 403)
  assert.equal((await viewer.request.get(url + direct.url)).status(), 403)
  const viewerAccount = await (await viewerPost('account')).json()
  const viewerSession = await (await viewerPost('play', { ...play, direct: true })).json()
  await admin('suspend', viewerAccount.user.id)
  assert.equal((await viewer.request.get(url + viewerSession.url)).status(), 401)
  await viewer.close()
  console.log('Viewer invitation, stream isolation and suspension passed')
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
  await transcode('480p', 'CPU')
  await transcode('Original', 'CPU')
  for (const device of one.inventory.devices) {
    if (device.kind === 'CPU' || !device.encode.includes('h264')) continue
    await admin('policy', one.id, { ...policy, devices: { cpu, [device.id]: cpu } })
    await transcode('720p', device.kind)
  }
  const copied = await request('play', { ...play, quality: 'Original', position: 16 })
  assert.equal((await page.request.get(url + copied.url)).status(), 200)
  await until(async () => {
    const p = await request('heartbeat', { id: copied.stream.id, position: 16 })
    return p.offset > 10 && p.offset < 11 && p.stream.source_bytes > 0
  }, 'Remote source seek missed the preceding keyframe')
  await request('heartbeat', { id: copied.stream.id, position: 5, stop: true })
  await admin('policy', two.id, { ...policy, priority: 201 })
  await transcode('Original', 'CPU', episode, true)
  await page.goto(url + '/#admin/workers')
  await expect(page.getByRole('heading', { name: 'Workers', exact: true })).toBeVisible()
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-workers.jpg' })
  await page.goto(url + '/#admin/performance')
  await expect(page.getByText('CPU utilization', { exact: true })).toBeVisible({ timeout: 15000 })
  await page.goto(url + '/#play/' + movie.id)
  await until(
    () => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime > 0 && !v.paused),
    'Browser did not play',
  )
  await btn('Playback quality').click()
  await page.getByText('480p · 1.5 Mbps', { exact: true }).click()
  await until(
    () => page.locator('video').evaluate((v: HTMLVideoElement) => v.videoHeight === 480 && !v.paused),
    'Resolution change failed',
  )
  await expect(page.getByText('My test subtitle')).toBeVisible()
  await btn('Playback info').click()
  await expect(page.getByText('480p · H.264 · 1.5 Mbps', { exact: true })).toBeVisible()
  await expect(page.getByText('libx264', { exact: true })).toBeVisible()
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
  await page.goto(url + '/#admin/activity')
  const active = await request('play', { ...play, quality: '480p' })
  assert.equal((await page.request.get(url + active.url)).status(), 200)
  assert.equal((await page.request.get(url + active.url.replace('index.m3u8', 'part0.m4s'))).status(), 200)
  const inspect = btn('Inspect Summer')
  await expect(inspect).toHaveCount(1)
  await inspect.click()
  await expect(page.getByText('Shared storage', { exact: true })).toBeVisible()
  await expect(page.getByText('Sent to worker', { exact: true })).toBeVisible()
  await expect(page.getByText('From worker', { exact: true })).toBeVisible()
  await expect(page.locator('.session-expanded').getByText('Sent to viewer').locator('..')).not.toContainText(
    '0.0 MB',
  )
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-activity.jpg' })
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  if (process.env.KINO_SCREENSHOT) await page.screenshot({ path: work + '/../kino-mobile.jpg' })
  await page.setViewportSize({ width: 1440, height: 940 })
  await request('heartbeat', { id: active.stream.id, position: 0, stop: true })
  console.log('Playback info and responsive activity details passed')
  await request('heartbeat', {
    id: (await request('play', { ...play, media: episode.id })).stream.id,
    position: 16,
    stop: true,
  })
  await page.goto('about:blank')
  await page.goto(url + '/#play/' + episode.id)
  await until(
    () =>
      page
        .locator('video')
        .evaluate((v: HTMLVideoElement) => v.currentTime > 5 && v.currentTime < 8 && !v.paused),
    'Video copy did not skip back to the requested point after a keyframe seek',
  )
  const resumed = Number(await page.getByLabel('Seek').inputValue())
  assert(resumed >= 15.9 && resumed < 19)
  await page.mouse.move(30, 30)
  await btn('Exit player').click()
  console.log('Browser player, quality switch, progress and performance charts passed')
  const pending = await request('play', { ...play, quality: '480p', position: 5 })
  assert.equal(pending.stream.worker, two.id)
  await admin('revoke', two.id)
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
  const recovery = Bun.spawnSync(['target/debug/kino-server', 'recover', 'emil']).stdout.toString().trim()
  await page.goto(recovery)
  await btn('Create passkey').click()
  await expect(btn('Profile')).toBeVisible()
  const account = await request('account', {})
  assert.equal(account.keys.length, 1)
  assert.equal(account.sessions.length, 1)
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('Recovery and worker revocation passed')
} catch (e) {
  console.error((await page.locator('body').innerText()).slice(0, 400), errors)
  throw e
} finally {
  await browser.close()
}
