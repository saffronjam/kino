import { art, isSeriesItem, type Media } from './api'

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
export function cover(m: Title) {
  if (!('episodes' in m)) return m.art ? art(m) : undefined
  const show = m.episodes.find((e) => e.series_art && e.tmdb)
  const fallback = m.episodes.find((e) => e.art)
  return show ? '/api/assets/series/' + show.tmdb + '.jpg' : fallback && art(fallback)
}

const episodeOrder = (a: Media, b: Media) =>
  (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0)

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
