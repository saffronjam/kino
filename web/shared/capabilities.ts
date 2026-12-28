import Hls from 'hls.js'
import type { Media } from '../src/api'
export async function capabilities(m: Media, video: HTMLVideoElement) {
  const codecs: Record<string, string> = {
    h264: 'avc1.640028',
    hevc: 'hvc1.1.6.L120.B0',
    hevc10: 'hvc1.2.4.L153.B0',
    av1: 'av01.0.08M.08',
    vp9: 'vp09.00.41.08',
    vp8: 'vp8',
  }
  const audio: Record<string, string> = {
    aac: 'mp4a.40.2',
    opus: 'opus',
    vorbis: 'vorbis',
    mp3: 'mp3',
    ac3: 'ac-3',
    eac3: 'ec-3',
  }
  const container = m.container === 'webm' ? 'webm' : 'mp4'
  const codec = codecs[m.video],
    ac = m.audio[0] && audio[m.audio[0].codec]
  const mime = 'video/' + container + '; codecs="' + codec + (ac ? ', ' + ac : '') + '"'
  let direct = Boolean(
    codec &&
    (!m.audio.length || ac) &&
    ['mp4', 'm4v', 'webm'].includes(m.container) &&
    video.canPlayType(mime),
  )
  const config = (
    height: number,
    width: number,
    contentType: string,
    bitrate: number,
  ): MediaDecodingConfiguration => ({
    type: 'file',
    video: { contentType, width, height, bitrate: bitrate || 5000000, framerate: 30 },
  })
  let maxHeight = 2160
  if (navigator.mediaCapabilities) {
    try {
      if (direct)
        direct = (
          await navigator.mediaCapabilities.decodingInfo(
            config(m.height, m.width, 'video/' + container + '; codecs="' + codec + '"', m.bitrate),
          )
        ).supported
      let supported = 0
      // Cropped H.264 (e.g. 1920×960) can be copied into HLS without scaling.
      // A preset one step down says nothing about support for the source.
      const source = m.video === 'h264' && !m.hdr
      const probes = [
        [2160, 3840, 25000000],
        [1080, 1920, 10000000],
        [720, 1280, 4000000],
        [480, 854, 1500000],
      ].filter(([h]) => (source ? h < m.height : h <= Math.max(480, m.height)))
      if (source) probes.unshift([m.height, m.width, m.bitrate])
      for (const [h, w, bitrate] of probes) {
        if (
          (
            await navigator.mediaCapabilities.decodingInfo(
              config(h, w, 'video/mp4; codecs="avc1.640028"', bitrate),
            )
          ).supported
        ) {
          supported = h
          break
        }
      }
      maxHeight = supported
    } catch {
      /* canPlayType provides the fallback */
    }
  }
  return {
    direct,
    hls: Hls.isSupported() || Boolean(video.canPlayType('application/vnd.apple.mpegurl')),
    maxHeight,
  }
}
