import { errorReason } from '../shared/player-errors'

type Event = {
  id: number
  time: number
  kind: string
  data: Record<string, string | number | boolean | null>
}

const reasons: Record<string, string> = {
  av_audio_error: 'AVPlay reported an audio problem',
  av_video_error: 'AVPlay reported a video problem',
  av_connection_error: 'AVPlay could not connect',
  av_stream_error: 'AVPlay could not read the stream',
  av_error: 'AVPlay reported a player error',
  hls_error: 'HLS playback error',
  player_error: 'The player could not continue',
  open_error: 'The player could not open the stream',
  subtitle_error: 'Could not load subtitles',
  heartbeat_error: 'Could not update the playback session',
  stalled: 'Media delivery stalled',
  worker_failed: 'The worker could not process the stream',
  ffmpeg_error: 'FFmpeg could not process the media',
  source_error: 'Could not read the source file',
  delivery_failed: 'Media delivery failed',
  expired: 'Playback session expired',
  worker_timeout: 'The worker did not respond in time',
  worker_disconnected: 'Lost connection to the worker',
  worker_unavailable: 'No worker available',
  no_compatible_stream: 'No compatible playback format available',
  server_interrupted: 'The server restarted during playback',
}

const ffmpegReasons: Record<string, string> = {
  audio: 'Audio processing error',
  video: 'Video processing error',
  timestamp: 'Media timestamp error',
  io: 'Media read or write error',
  cuda_memory: 'Insufficient GPU memory on the worker',
}

export function issueReason({ kind, data }: Event) {
  if (kind === 'ffmpeg_error' && typeof data.class === 'string')
    return ffmpegReasons[data.class] ?? reasons.ffmpeg_error
  if (kind === 'av_http' && Number(data.http_status) >= 400) return 'HTTP request failed'
  return errorReason(kind, data.code) ?? reasons[kind]
}

// Only use playback evidence from this device session. A retry or a track
// selection alone does not establish that playback resumed.
export function recoveries(events: Event[]) {
  const result = new Map<number, string>()
  let next: Event | undefined,
    action = ''
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind === 'playing' || e.kind === 'progressing') {
      next = e
      action = ''
    } else if (['handoff', 'ended', 'access_ended'].includes(e.kind)) {
      next = undefined
    } else if (e.kind === 'fallback' || e.kind === 'retry') {
      action = e.kind
    } else if (next && issueReason(e)) {
      const elapsed =
        (typeof next.data.at === 'number' && typeof e.data.at === 'number'
          ? next.data.at - e.data.at
          : next.time - e.time) / 1000
      if (
        elapsed < 0 ||
        (typeof e.data.seq === 'number' && typeof next.data.seq === 'number' && next.data.seq <= e.data.seq)
      )
        continue
      const evidence = next.kind === 'progressing' ? 'Position advanced' : 'Player reported playback'
      const delay =
        elapsed > 0 ? ' after ' + (elapsed < 0.1 ? '<0.1' : Number(elapsed.toFixed(1))) + ' s' : ''
      result.set(e.id, evidence + delay + (action ? ' (' + action + ')' : ''))
    }
  }
  return result
}
