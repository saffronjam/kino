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

export function languageLabel(value: string) {
  const language = value.trim()
  const code = language.toLowerCase()
  if (!code || code === 'und') return ''
  if (code === 'en' || code === 'eng') return 'Eng'
  if (code === 'sv' || code === 'swe') return 'Swe'
  return language[0].toUpperCase() + (language.length <= 3 ? code : language).slice(1)
}

export function audioLabel(track: Media['audio'][number]) {
  return [languageLabel(track.language), codecLabel(track.codec), track.channels + ' ch']
    .filter(Boolean)
    .join(' · ')
}

export function subtitleLabel(value: string) {
  const match = /^(.*?) · track (\d+)$/.exec(value)
  if (!match) return languageLabel(value) || 'Unknown'
  return (languageLabel(match[1]) || 'Embedded') + ' · Track ' + match[2]
}
