import { useState, useEffect } from 'react'
export function stored<T>(key: string, fallback: T): T {
  try {
    const data = localStorage.getItem('kino.mock.' + key)
    return data ? JSON.parse(data) : fallback
  } catch {
    return fallback
  }
}
export function useSetting<T>(key: string, fallback: T, normalize?: (value: T) => T) {
  const [value, set] = useState<T>(() => {
    const saved = stored(key, fallback)
    return normalize ? normalize(saved) : saved
  })
  useEffect(() => {
    try {
      localStorage.setItem('kino.mock.' + key, JSON.stringify(value))
    } catch {
      /* Private browsing */
    }
  }, [key, value])
  return [value, set] as const
}

export const qualities = ['Original', '1080p\u{2003}10 Mbps', '720p\u{2003}4 Mbps']
export const defaultPreferences = {
  subtitles: 'Swedish',
  quality: qualities[0],
  size: 'Medium',
  font: 'Sans serif',
  weight: 'Medium',
  color: '#ffffff',
  background: '#000000',
  opacity: 60,
  edge: 'Shadow',
  position: 15,
  overlap: 'Stack both',
}
export type Preferences = typeof defaultPreferences
export const defaultConfig = {
  streams: '2',
  scan: 'Every hour',
  subtitles: true,
  thumbnails: true,
  order: ['QSV', 'NVENC', 'CPU'] as Encoder[],
  enabled: [] as Encoder[],
}
export type Encoder = 'QSV' | 'NVENC' | 'CPU'
export const encoderNames = { QSV: 'Intel Quick Sync', NVENC: 'NVIDIA NVENC', CPU: 'Software (CPU)' }
export type Config = typeof defaultConfig

export function normalizeConfig(saved: Partial<Config>): Config {
  // Only an explicit allow-list counts as consent to transcode.
  const { streams, scan, subtitles, thumbnails, order, enabled } = { ...defaultConfig, ...saved }
  return { streams, scan, subtitles, thumbnails, order, enabled }
}

export function readConfig(name: string): Config {
  return normalizeConfig(stored<Partial<Config>>('config.' + name, {}))
}

export function canEncode(id: string, codec: string) {
  return ['h264', 'hevc', 'hevc10'].includes(codec) || (id === 'NVENC' && codec === 'av1')
}

export function eligibleEncoders(
  machine: { name: string; hardware: string[] },
  config: Config,
  disabled: string[],
  codec = 'h264',
) {
  return config.order.filter(
    (id) =>
      config.enabled.includes(id) &&
      canEncode(id, codec) &&
      (id === 'CPU' ||
        (machine.hardware.includes(id) && !disabled.includes([machine.name, id, codec].join(':')))),
  )
}

export function move<T>(items: T[], from: number, to: number) {
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}
