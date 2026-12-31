import { expect, test } from 'bun:test'
import { ErrorDetails, ErrorTypes } from 'hls.js'
import { errorReason, hlsFailure, mediaFailure } from '../shared/player-errors'
import { PlaybackTrace } from '../shared/playback-trace'
import { recoveries, issueReason } from '../src/playback-issues'

test('HTML media and HLS failures carry only recognized details', () => {
  const media = mediaFailure({ code: 3 })
  expect(media).toEqual({ code: 'MEDIA_ERR_DECODE', fatal: true })
  expect(errorReason('player_error', media.code)).toContain('decode')
  expect(mediaFailure({ code: 17 }).code).toBeUndefined()
  expect(mediaFailure(null, new DOMException('secret', 'NotAllowedError')).code).toBe('NotAllowedError')
  const hls = hlsFailure({
    type: ErrorTypes.NETWORK_ERROR,
    details: ErrorDetails.FRAG_LOAD_ERROR,
    fatal: false,
    response: { code: 503, url: 'https://secret', text: 'private', data: 'private' },
  })
  expect(hls).toEqual({ code: 'fragLoadError', fatal: false, http_status: 503 })
  expect(errorReason('hls_error', hls.code)).toContain('segment')
  expect(errorReason('hls_error', media.code)).toBeUndefined()
  expect(errorReason('av_error', 'constructor')).toBeUndefined()
  expect(hlsFailure({ type: ErrorTypes.MEDIA_ERROR, details: ErrorDetails.UNKNOWN, fatal: true }).code).toBe(
    'mediaError',
  )
})

test('AVPlay callbacks coalesce and progress evidence is recorded once, never on a seek', () => {
  const trace = new PlaybackTrace()
  const code = 'PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC'
  trace.event('av_audio_error', 5, { code, fatal: false })
  trace.event('av_audio_error', 5, { code, fatal: true })
  trace.advanced(7)
  const batch = trace.take()
  expect(batch.events).toHaveLength(1)
  expect(batch.events[0]).toMatchObject({ code, fatal: true })
  trace.event('hls_error', 8, { code: 'fragLoadError', fatal: false })
  trace.advanced(8.7)
  trace.advanced(9)
  trace.event('stalled', 9)
  trace.event('seek', 9, 60)
  trace.advanced(60)
  expect(trace.take().events.map((e) => e.kind)).toEqual(['hls_error', 'progressing', 'stalled', 'seek'])
})

test('recovery requires later same-session playback, using device time even when batched', () => {
  const event = (id: number, kind: string, seq = id) => ({
    id,
    kind,
    time: 10000,
    data: { seq, at: seq * 1000 },
  })
  const error = event(1, 'av_audio_error')
  expect(recoveries([error, event(2, 'av_audio_track'), event(3, 'retry')]).size).toBe(0)
  expect(recoveries([error, event(2, 'fallback'), event(3, 'playing')]).get(1)).toBe(
    'Player reported playback after 2 s (fallback)',
  )
  expect(recoveries([error, event(2, 'handoff'), event(3, 'playing')]).size).toBe(0)
  expect(recoveries([error, event(2, 'playing', 0)]).size).toBe(0)
})

test('worker errors explain what failed without a raw FFmpeg message', () => {
  expect(issueReason({ id: 1, time: 2, kind: 'ffmpeg_error', data: { class: 'cuda_memory' } })).toBe(
    'Insufficient GPU memory on the worker',
  )
})
