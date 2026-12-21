import { CircleAlert, LoaderCircle, TriangleAlert, X } from 'lucide-react'
import type { Scenario } from './simulation'

const loading = { startup: 'Starting video…', seeking: 'Seeking…', buffering: 'Buffering…' }
const warnings = {
  slow: ['Slow connection', 'Your connection may be too slow for this bitrate. Try a lower quality.'],
  fallback: ['Encoder unavailable', ''],
  captions: [
    'Subtitles unavailable',
    'The selected track could not be loaded. Playback will continue without subtitles.',
  ],
}
const errors = {
  stalled: ['Playback stalled', 'The video stopped receiving data. Retry or select a lower quality.'],
  missing: ['File not found', 'The file may have moved or the media drive may be disconnected.'],
  corrupt: [
    'Cannot read this video',
    'The media file appears damaged. Check the original file before trying again.',
  ],
  unsupported: [
    'Unsupported format',
    'This browser cannot play the original format. Choose a converted quality to continue.',
  ],
  blocked: [
    'No compatible encoder enabled',
    'This quality needs an H.264 encoder. Play the original or enable a compatible encoder in Administration.',
  ],
  failed: ['Transcoding failed', 'The encoder stopped processing this video. Retry or play the original.'],
  connection: ['Connection lost', 'Kino lost contact with the server. Check your connection and retry.'],
  expired: ['Session expired', 'Sign in again to continue watching from this point.'],
}

export function isBlocking(state: Scenario) {
  return state in loading || state in errors
}
export function PlaybackState({
  state,
  fallback,
  recover,
  back,
  incompatible,
}: {
  state: Scenario
  fallback: string
  incompatible: boolean
  recover: (action: 'retry' | 'original' | 'quality' | 'subs' | 'dismiss') => void
  back: () => void
}) {
  if (state in loading)
    return (
      <div className="play-state loading" role="status">
        <LoaderCircle className="spin" />
        {loading[state as keyof typeof loading]}
      </div>
    )
  if (state in warnings) {
    const [title, detail] = warnings[state as keyof typeof warnings]
    return (
      <aside className="play-warning" role="status">
        <TriangleAlert size={20} />
        <div>
          <strong>{title}</strong>
          <small>{detail || fallback}</small>
          <button
            onClick={() => recover(state === 'slow' ? 'quality' : state === 'captions' ? 'subs' : 'retry')}
          >
            {state === 'slow'
              ? 'Change quality'
              : state === 'captions'
                ? 'Choose subtitles'
                : 'Retry encoder'}
          </button>
        </div>
        <button onClick={() => recover('dismiss')} aria-label="Dismiss warning">
          <X size={18} />
        </button>
      </aside>
    )
  }
  if (!(state in errors)) return null
  const [title, detail] = errors[state as keyof typeof errors]
  return (
    <section className="play-state" role="alert">
      <CircleAlert />
      <h2>{title}</h2>
      <p>
        {state === 'blocked' && incompatible
          ? 'This browser cannot play the original. Enable an H.264 encoder in Administration to convert it.'
          : detail}
      </p>
      <div className="actions">
        {state !== 'blocked' && state !== 'unsupported' && (
          <button className="button primary" onClick={() => recover('retry')}>
            {state === 'expired' ? 'Sign in again' : 'Retry'}
          </button>
        )}
        {!incompatible && (state === 'blocked' || state === 'failed') && (
          <button
            className={'button ' + (state === 'blocked' ? 'primary' : 'glass')}
            onClick={() => recover('original')}
          >
            Play original
          </button>
        )}
        {(state === 'stalled' || state === 'unsupported') && (
          <button
            className={'button ' + (state === 'unsupported' ? 'primary' : 'glass')}
            onClick={() => recover('quality')}
          >
            Change quality
          </button>
        )}
        {state === 'blocked' && (
          <a className="button glass" href="#admin/settings">
            Encoder settings
          </a>
        )}
        <button className="button glass" onClick={back}>
          Back
        </button>
      </div>
    </section>
  )
}
