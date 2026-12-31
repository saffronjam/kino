import { errorReason } from '../../../shared/player-errors'
import type { Engine, VideoEvents } from '../platform'

type Done = () => void
export interface AVPlay {
  open(url: string): void
  close(): void
  play(): void
  pause(): void
  setDisplayRect(x: number, y: number, width: number, height: number): void
  setDisplayMethod(method: string): void
  setListener(listener: {
    onbufferingstart: Done
    onbufferingcomplete: Done
    onstreamcompleted: Done
    onerror: (code?: string) => void
    onerrormsg: (code: string) => void
    onevent: (code: string, data: unknown) => void
  }): void
  prepareAsync(ready: Done, failed: Done): void
  seekTo(milliseconds: number, ready: Done, failed: Done): void
  getCurrentStreamInfo?(): { type: string; index: number }[]
  getCurrentTime(): number
}
export function nativePlayer(av: AVPlay, host: HTMLElement, events: VideoEvents): Engine {
  const surface = host.ownerDocument.createElement('object')
  surface.type = 'application/avplayer'
  host.append(surface)
  let closed = false,
    playing = false
  let abort: Done | undefined
  return {
    name: 'AVPlay',
    open(url, _adaptive, start) {
      return new Promise<void>((resolve, reject) => {
        abort = () => reject(Error('Player closed'))
        const fail = () => {
          if (closed) return
          if (playing) events.error()
          else reject(Error('AVPlay could not play this stream'))
        }
        // The native decoder may select a different track than requested.
        // Query only on startup and buffer recovery, never on a clock tick.
        const audioTrack = () => {
          if (!av.getCurrentStreamInfo) return
          try {
            const audio = av.getCurrentStreamInfo().find((track) => track.type === 'AUDIO')
            events.diagnostic?.('av_audio_track', audio?.index ?? -1)
          } catch {
            // Some models do not expose this information for HLS.
          }
        }
        const play = () => {
          if (closed) return
          try {
            av.play()
            playing = true
            audioTrack()
            resolve()
          } catch {
            fail()
          }
        }
        // Never forward native error text or URLs to the server.
        const diagnostic = (code: unknown, fatal: boolean) => {
          if (closed || code === 'PLAYER_ERROR_NONE') return
          const name = typeof code === 'string' ? code : ''
          const kind = name.includes('AUDIO')
            ? 'av_audio_error'
            : name.includes('VIDEO')
              ? 'av_video_error'
              : name.includes('CONNECTION')
                ? 'av_connection_error'
                : name.includes('STREAM')
                  ? 'av_stream_error'
                  : 'av_error'
          events.diagnostic?.(kind, { code: errorReason(kind, name) ? name : undefined, fatal })
        }
        av.open(url)
        av.setDisplayRect(0, 0, 1920, 1080)
        av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX')
        av.setListener({
          onbufferingstart: () => {
            if (!closed) events.waiting(true)
          },
          onbufferingcomplete: () => {
            if (!closed && playing) {
              events.waiting(false)
              audioTrack()
            }
          },
          onstreamcompleted: () => {
            if (!closed) events.end()
          },
          onerror: (code) => {
            diagnostic(code, true)
            fail()
          },
          onerrormsg: (code) => diagnostic(code, false),
          onevent: (code, data) => {
            if (closed) return
            const value = typeof data === 'number' || typeof data === 'string' ? Number(data) : undefined
            if (
              code === 'PLAYER_MSG_HTTP_ERROR_CODE' &&
              value &&
              Number.isInteger(value) &&
              value >= 400 &&
              value <= 599
            )
              events.diagnostic?.('av_http', { http_status: value, fatal: false })
            if (code === 'PLAYER_MSG_BITRATE_CHANGE') events.diagnostic?.('av_bitrate', value)
            if (code === 'PLAYER_MSG_RESOLUTION_CHANGED') events.diagnostic?.('av_resolution')
          },
        })
        av.prepareAsync(() => {
          if (closed) return
          try {
            if (start > 0)
              av.seekTo(
                Math.round(start * 1000),
                () => {
                  if (!closed) events.diagnostic?.('seeked', start)
                  play()
                },
                fail,
              )
            else play()
          } catch {
            fail()
          }
        }, fail)
      })
    },
    position: () => av.getCurrentTime() / 1000,
    buffered: () => undefined,
    play: () => av.play(),
    pause: () => av.pause(),
    close() {
      if (closed) return
      closed = true
      abort?.()
      try {
        av.close()
      } catch {
        /* A rejected open can leave AVPlay in NONE. */
      }
      surface.remove()
    },
  }
}
