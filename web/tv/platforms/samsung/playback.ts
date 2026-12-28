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
    onerror: Done
  }): void
  prepareAsync(ready: Done, failed: Done): void
  seekTo(milliseconds: number, ready: Done, failed: Done): void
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
        const play = () => {
          if (closed) return
          try {
            av.play()
            playing = true
            resolve()
          } catch {
            fail()
          }
        }
        av.open(url)
        av.setDisplayRect(0, 0, 1920, 1080)
        av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX')
        av.setListener({
          onbufferingstart: () => {
            if (!closed) events.waiting(true)
          },
          onbufferingcomplete: () => {
            if (!closed && playing) events.waiting(false)
          },
          onstreamcompleted: () => {
            if (!closed) events.end()
          },
          onerror: fail,
        })
        av.prepareAsync(() => {
          if (closed) return
          try {
            if (start > 0) av.seekTo(Math.round(start * 1000), play, fail)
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
