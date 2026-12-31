import type { Failure } from './player-errors'

// One nonce for the lifetime of the player. The server scopes it to the
// viewer and media. No additional network traffic on the playback path.
export type EngineEvent =
  | 'av_audio_track'
  | 'hls_error'
  | 'player_error'
  | 'stalled'
  | 'seeked'
  | 'av_http'
  | 'av_bitrate'
  | 'av_resolution'
  | 'av_audio_error'
  | 'av_video_error'
  | 'av_stream_error'
  | 'av_connection_error'
  | 'av_error'
type Kind =
  | EngineEvent
  | 'playing'
  | 'pause'
  | 'resume'
  | 'waiting'
  | 'buffered'
  | 'seek'
  | 'skip_intro'
  | 'next_episode'
  | 'autoplay'
  | 'ended'
  | 'subtitle'
  | 'subtitle_error'
  | 'audio'
  | 'quality'
  | 'volume'
  | 'suspend'
  | 'retry'
  | 'fallback'
  | 'avplay'
  | 'html'
  | 'hls'
  | 'progressing'
  | 'open_error'
  | 'heartbeat_error'
type Sample = Partial<Failure> & {
  nextSeason?: number
  nextEpisode?: number
  kind: Kind
  at: number
  seq: number
  position: number
  value?: number
}

export class PlaybackTrace {
  private readonly player = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  private sequence = 0
  private waitingSince?: number
  private pending: Sample[] = []
  private checkFrom?: number
  // Only record the first observed movement after a warning. A seek is not recovery.
  advanced(position: number) {
    if (this.checkFrom !== undefined && position >= this.checkFrom + 0.5) this.event('progressing', position)
  }
  event(kind: Kind, position: number, value?: number | Failure) {
    if (
      kind === 'playing' ||
      kind === 'progressing' ||
      kind === 'seek' ||
      kind === 'skip_intro' ||
      kind === 'seeked' ||
      kind === 'ended'
    )
      this.checkFrom = undefined
    if (kind === 'stalled') this.checkFrom = position
    if (typeof value === 'object') {
      this.checkFrom = value.fatal ? undefined : position
      // AVPlay can deliver the same failure to both native listeners.
      const last = this.pending[this.pending.length - 1]
      if (
        kind.startsWith('av_') &&
        last?.kind === kind &&
        value.code &&
        last.code === value.code &&
        last.fatal === false &&
        value.fatal &&
        Date.now() - last.at < 1000
      ) {
        last.fatal = true
        return
      }
    }
    if (kind === 'waiting') this.waitingSince ??= performance.now()
    if (kind === 'buffered' || kind === 'playing') {
      if (this.waitingSince !== undefined) value = (performance.now() - this.waitingSince) / 1000
      this.waitingSince = undefined
    }
    if (this.pending.length >= 32) this.pending.shift()
    const data = typeof value === 'object' ? value : { value }
    this.pending.push({ kind, position, at: Date.now(), seq: ++this.sequence, ...data })
  }
  // Flush the destination with the outgoing session, before the next player opens.
  finish(duration: number, next?: { season: number | null; episode: number | null }, selectedAt?: number) {
    if (next && selectedAt !== undefined) this.advanceEpisode('next_episode', selectedAt, next)
    this.event('ended', duration)
    if (next && selectedAt === undefined) this.advanceEpisode('autoplay', duration, next)
  }
  private advanceEpisode(
    kind: 'next_episode' | 'autoplay',
    position: number,
    next: { season: number | null; episode: number | null },
  ) {
    this.event(kind, position)
    const event = this.pending[this.pending.length - 1]
    event.nextSeason = next.season ?? undefined
    event.nextEpisode = next.episode ?? undefined
  }
  take(buffer?: number) {
    const events = this.pending
    this.pending = []
    return { player: this.player, events, buffer }
  }
  retry(events: Sample[]) {
    this.pending = [...events, ...this.pending].slice(-32)
  }
}
