import { isSeriesItem, type Media } from './api'

export type Series = Pick<Media, 'id' | 'title' | 'year' | 'genres' | 'added'> & {
  episodes: Media[]
}
export type Title = Series | Media
export const seriesId = (m: Media) =>
  m.tmdb ? 'tmdb-' + m.tmdb : encodeURIComponent(JSON.stringify([m.title.toLowerCase(), m.year]))
export const episodeName = (m: Media) =>
  m.episode_title || (m.episode == null ? 'Episode' : 'Episode ' + m.episode)

export function filterTitles(items: Title[], genre: string, hideWatched: boolean) {
  return items.filter(
    (m) =>
      (genre === 'All genres' || m.genres.includes(genre)) && (!hideWatched || 'episodes' in m || !m.watched),
  )
}

export function continueWatching(items: Media[]) {
  const recent = items.filter((m) => m.position > 0).sort((a, b) => b.updated - a.updated)
  const seen = new Set<string>()
  const result: Media[] = []
  let movies = 0
  let episodes = 0
  for (const item of recent) {
    if (!isSeriesItem(item)) {
      if (item.dismissed || movies === 3) continue
      movies++
    } else {
      const show = seriesId(item)
      if (seen.has(show) || episodes === 3) continue
      // Dismissing the latest episode also keeps older progress off this shelf.
      seen.add(show)
      if (item.dismissed) continue
      episodes++
    }
    result.push(item)
    if (movies === 3 && episodes === 3) break
  }
  return result
}

export const titleLink = (m: Title) => ('episodes' in m ? '#series/' : '#title/') + m.id
export function artwork(key: string, width: 480 | 768 | 1024 | 'original' = 'original') {
  return '/api/artwork/' + key + '/' + width + '.jpg'
}

// object-fit: cover may crop the sides of the 16:9 image on tall tiles.
export function tileSource(key: string, width: number, height: number, density = 1) {
  const needed = Math.max(width, (height * 16) / 9) * density
  return artwork(
    key,
    ([480, 768, 1024] as const).find((w) => w >= needed),
  )
}

export function cover(m: Title) {
  if (!('episodes' in m)) return m.cover
  return m.episodes.find((e) => e.backdrop)?.backdrop ?? m.episodes.find((e) => e.cover)?.cover
}

const episodeOrder = (a: Media, b: Media) =>
  (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0)

// Use the same identity and ordering as the episode list. Alternative
// encodes of one episode and unnumbered extras aren't the next episode.
export function nextEpisode(items: Media[], current: Media) {
  if (!isSeriesItem(current) || current.episode == null) return
  const show = seriesId(current)
  let next: Media | undefined
  for (const item of items) {
    if (!isSeriesItem(item) || item.episode == null || episodeOrder(item, current) <= 0) continue
    if ((!next || episodeOrder(item, next) < 0) && seriesId(item) === show) next = item
  }
  return next
}

export function titles(items: Media[]) {
  const groups = new Map<string, Series>()
  const results: Title[] = []
  for (const m of items) {
    if (!isSeriesItem(m)) {
      results.push(m)
      continue
    }
    const id = seriesId(m)
    let group = groups.get(id)
    if (!group) {
      group = { id, title: m.title, year: m.year, genres: m.genres, added: m.added, episodes: [] }
      groups.set(id, group)
      results.push(group)
    }
    group.episodes.push(m)
    group.added = Math.max(group.added, m.added)
  }
  for (const group of groups.values()) group.episodes.sort(episodeOrder)
  return results
}

export type WatchTarget = Title | { title: string; episodes: Media[] }

export function watchOptions(item: WatchTarget) {
  const group = 'episodes' in item
  const items = group ? item.episodes : [item]
  return {
    items,
    subject: group ? ('id' in item ? ' series' : ' season') : '',
    canWatch: items.some((m) => !m.watched),
    canUnwatch: items.some((m) => m.watched),
  }
}
