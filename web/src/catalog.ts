import type { Media } from './api'

const seriesKey = (m: Media) => JSON.stringify([m.title, m.year])
const episodeOrder = (a: Media, b: Media) =>
  (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0)

export function episodesFor(title: Media, items: Media[]) {
  if (title.episode === null) return []
  const key = seriesKey(title)
  return items.filter((m) => m.episode !== null && seriesKey(m) === key).sort(episodeOrder)
}

// Keep the most recent addition date for sorting, even when playback starts at an earlier episode.
export function titles(items: Media[]) {
  const groups = new Map<string, Media>()
  for (const m of items) {
    if (m.episode === null) {
      groups.set(m.id, m)
      continue
    }
    const key = seriesKey(m)
    const old = groups.get(key)
    if (!old) {
      groups.set(key, m)
      continue
    }
    const resume = (old.position ? old.updated : -1) - (m.position ? m.updated : -1)
    const first = (resume || episodeOrder(m, old)) < 0 ? m : old
    groups.set(key, { ...first, added: Math.max(m.added, old.added) })
  }
  return [...groups.values()]
}
