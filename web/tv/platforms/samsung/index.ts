import { keyboard, lifecycle, type Platform, type PlayerFactory, type Key } from '../platform'
import { htmlPlayer } from '../browser'
import { nativePlayer, type AVPlay } from './playback'

export type SamsungWindow = {
  webapis: {
    avplay: AVPlay
    productinfo?: { isUdPanelSupported: () => boolean }
  }
  tizen: {
    tvinputdevice: {
      registerKey(name: string): void
      registerKeyBatch(names: string[], ready: () => void, failed: () => void): void
    }
    application: { getCurrentApplication(): { hide(): void } }
  }
}
const codes: Record<number, Key> = {
  10009: 'back',
  13: 'select',
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
  415: 'play',
  19: 'pause',
  10252: 'toggle',
  413: 'stop',
  417: 'forward',
  412: 'rewind',
}
export function samsung(win: SamsungWindow): Platform {
  const { tizen, webapis } = win
  const keys = ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaFastForward', 'MediaRewind']
  function individually() {
    for (const key of keys) {
      try {
        tizen.tvinputdevice.registerKey(key)
      } catch {
        /* Models expose different transport keys. */
      }
    }
  }
  try {
    tizen.tvinputdevice.registerKeyBatch(keys, () => {}, individually)
  } catch {
    individually()
  }
  const native: PlayerFactory = (host, events) => nativePlayer(webapis.avplay, host, events)
  let maxHeight: number | undefined
  return {
    name: 'Samsung TV',
    storage: localStorage,
    subscribe: (fn, release) => keyboard(fn, release, codes),
    lifecycle,
    leave: () => tizen.application.getCurrentApplication().hide(),
    async capabilities(m) {
      if (!maxHeight) {
        try {
          maxHeight = webapis.productinfo?.isUdPanelSupported() ? 2160 : 1080
        } catch {
          maxHeight = 1080
        }
      }
      // AVPlay probes the actual file on open. Retry through the server on unsupported profiles.
      const direct =
        m.height <= maxHeight &&
        ['mp4', 'm4v', 'mkv', 'webm'].includes(m.container) &&
        ['h264', 'hevc', 'hevc10', 'vp9', 'av1'].includes(m.video) &&
        (!m.audio.length || ['aac', 'ac3', 'eac3', 'mp3', 'opus'].includes(m.audio[0].codec))
      return { direct, hls: true, maxHeight }
    },
    players(media, hls, start) {
      // AVPlay can jump to the next keyframe on seek. Prefer the HTML
      // decoder for precise positioning within a directly playable H.264 file.
      const precise =
        start > 0 && !hls && ['mp4', 'm4v', 'mkv'].includes(media.container) && media.video === 'h264'
      return precise ? [htmlPlayer, native] : [native, htmlPlayer]
    },
  }
}
