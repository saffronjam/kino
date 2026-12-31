import type { Media } from './api'

// Keep FFmpeg identifiers intact for capability checks and playback requests.
const codecs = new Map([
  ['h264', 'H.264'],
  ['hevc10', 'HEVC 10-bit'],
  ['mpeg1video', 'MPEG-1'],
  ['mpeg2video', 'MPEG-2'],
  ['mpeg4', 'MPEG-4'],
  ['aac', 'AAC'],
  ['ac3', 'AC-3'],
  ['eac3', 'E-AC-3'],
  ['truehd', 'TrueHD'],
  ['opus', 'Opus'],
  ['vorbis', 'Vorbis'],
])

export function codecLabel(codec: string) {
  return codecs.get(codec.toLowerCase()) ?? codec.toUpperCase()
}

export function containerLabel(container: string) {
  return container.toLowerCase() === 'webm' ? 'WebM' : container.toUpperCase()
}

let languages: Intl.DisplayNames | undefined

export function languageLabel(value: string) {
  const language = value.trim()
  const code = language.toLowerCase().replaceAll('_', '-')
  if (!code || code === 'und') return ''
  // Track metadata can be an ISO code, a language tag or a descriptive title.
  if (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(code) && typeof Intl.DisplayNames === 'function') {
    try {
      languages ??= new Intl.DisplayNames('en', {
        type: 'language',
        languageDisplay: 'standard',
        fallback: 'none',
      })
      const name = languages.of(code)
      if (name) return name
    } catch {
      // Preserve malformed tags as supplied by the file.
    }
  }
  return language[0].toUpperCase() + language.slice(1)
}

export function audioFormat(codec: string, channels: number) {
  return [codecLabel(codec), channels > 0 ? channels + ' ch' : ''].filter(Boolean)
}

export function audioOptions(tracks: Media['audio']) {
  const choices = tracks.map((track, i) => ({
    label: languageLabel(track.language) || 'Track ' + (i + 1),
    detail: audioFormat(track.codec, track.channels),
  }))
  // Keep the original track index when the visible labels would be identical.
  return choices.map((choice, i) =>
    choices.some(
      (other) =>
        other !== choice &&
        other.label === choice.label &&
        other.detail[0] === choice.detail[0] &&
        other.detail[1] === choice.detail[1],
    )
      ? { ...choice, label: choice.label + ' ' + (i + 1) }
      : choice,
  )
}

export function audioParts(track: Media['audio'][number]) {
  return [languageLabel(track.language), ...audioFormat(track.codec, track.channels)].filter(Boolean)
}

export function subtitleLabel(value: string) {
  const match = /^(.*?) · track (\d+)$/.exec(value)
  if (!match) return languageLabel(value) || 'Unknown'
  return (languageLabel(match[1]) || 'Embedded') + ' (Track ' + match[2] + ')'
}
