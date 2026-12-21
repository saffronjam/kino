import { chromium, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
const work = process.argv[2]
const url = process.env.KINO_ORIGIN!
const browser = await chromium.launch({ executablePath: process.env.KINO_CHROMIUM })
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
page.setDefaultTimeout(10000)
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
  const media = (await (await page.request.get(url + '/api/library')).json()).items
  const movie = media.find((m: { title: string }) => m.title === 'Summer')
  assert.equal(movie.subtitles[0], 'sv')
  const play = { media: movie.id, position: 0, hls: true, maxHeight: 1080, quality: 'Auto' }
  await request('play', play, 400)
  const direct = await request('play', { ...play, direct: true })
  assert.equal(direct.stream.mode, 'Direct play')
  const range = await page.request.get(url + direct.url, { headers: { Range: 'bytes=42-95' } })
  assert.equal(range.status(), 206)
  assert.equal((await range.body()).length, 54)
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
  const [one, two] = data.workers
  const cpu = { enabled: true, limit: 1, disabled: [] }
  const policy = { accepting: true, priority: 100, limit: 2, devices: { cpu } }
  await admin('policy', one.id, policy)
  const transcode = async (q: string, kind: string) => {
    const p = await request('play', { ...play, quality: q })
    assert(p.stream.reason.includes(kind), p.stream.reason)
    const res = await page.request.get(url + p.url)
    assert.equal(res.status(), 200)
    const playlist = await res.text()
    assert(playlist.includes('#EXTINF:'))
    const fragment = await page.request.get(url + p.url.replace('index.m3u8', 'part0.m4s'))
    assert((await fragment.body()).length > 1000)
    await request('heartbeat', { id: p.stream.id, position: 5, stop: true })
    console.log(p.stream.mode, kind, 'fMP4 HLS passed')
  }
  await transcode('480p', 'CPU')
  await transcode('Original', 'CPU')
  const nv = one.inventory.devices.find(
    (d: { kind: string; encode: string[] }) => d.kind === 'NVENC' && d.encode.includes('h264'),
  )
  if (nv) {
    await admin('policy', one.id, { ...policy, devices: { cpu, [nv.id]: cpu } })
    await transcode('720p', 'NVENC')
  }
  await admin('policy', two.id, { ...policy, priority: 201 })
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
  await btn('Exit player').click()
  await expect(page.getByText('Resume', { exact: true })).toBeVisible()
  console.log('Browser player, quality switch, progress and performance charts passed')
  const pending = await request('play', { ...play, quality: '480p', position: 5 })
  assert.equal(pending.stream.worker, two.id)
  await admin('revoke', two.id)
  await until(async () => {
    const p = await request('heartbeat', { id: pending.stream.id, position: 5 })
    return (
      p.stream.worker === one.id &&
      p.stream.job !== pending.stream.job &&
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
