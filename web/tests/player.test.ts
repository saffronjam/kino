import { expect, test } from 'bun:test'
import type { Media, Stream } from '../src/api'
import { capabilities } from '../src/player'
import { formats } from '../src/playback'

test('probe the original H.264 dimensions before falling back to preset resolutions', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaCapabilities')
  let max = 960
  Object.defineProperty(navigator, 'mediaCapabilities', {
    configurable: true,
    value: {
      decodingInfo: async ({ video }: MediaDecodingConfiguration) => ({ supported: video!.height <= max }),
    },
  })
  try {
    const m = { video: 'h264', height: 960, width: 1920, container: 'mkv', audio: [] } as unknown as Media
    const video = { canPlayType: () => 'probably' } as unknown as HTMLVideoElement
    expect((await capabilities(m, video)).maxHeight).toBe(960)
    max = 720
    expect((await capabilities(m, video)).maxHeight).toBe(720)
  } finally {
    if (descriptor) Object.defineProperty(navigator, 'mediaCapabilities', descriptor)
    else Reflect.deleteProperty(navigator, 'mediaCapabilities')
  }
})

test('playback info distinguishes real-time encode speed from network throughput', () => {
  const stream = {
    mode: 'Transcode',
    worker: 'test',
    state: 'running',
    speed: 0.91,
    pipeline: { video: 'h264', container: 'mkv' },
  } as Stream
  expect(formats(stream)).toMatchObject({ 'Transcode speed': '0.9×' })
  expect(Object.values(formats({ ...stream, mode: 'Direct play' }))).not.toContain('0.9×')
})
