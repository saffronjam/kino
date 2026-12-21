import { useState, useEffect } from 'react'
export function stored<T>(key: string, fallback: T): T {
  try {
    const data = localStorage.getItem('kino.' + key)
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
      localStorage.setItem('kino.' + key, JSON.stringify(value))
    } catch {
      /* Private browsing */
    }
  }, [key, value])
  return [value, set] as const
}

export const qualities = ['Auto', 'Original', '2160p', '1080p', '720p', '480p']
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
export function move<T>(items: T[], from: number, to: number) {
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}
