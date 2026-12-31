import { expect, test } from 'bun:test'
import type { Media } from '../src/api'
import { continueWatching, filterTitles, nextEpisode, titles, tileSource, cover } from '../src/catalog'

const first = {
  id: 'a',
  title: 'Island',
  year: 2024,
  source_kind: 'series',
  season: 1,
  episode: 1,
  position: 0,
  added: 1,
  updated: 0,
} as Media
const later = { ...first, id: 'b', season: 2, added: 10 }
const special = { ...first, id: 'c', episode: 0 }
const remake = { ...first, id: 'd', year: 2026 }
const movie = { ...first, id: 'e', source_kind: 'movies' as const, episode: null, season: null }

test('one entry per series, sorted episodes and separate movies and remakes', () => {
  const items = [later, first, special, remake, movie]
  const all = titles(items)
  expect(all).toHaveLength(3)
  expect(all[0]).toMatchObject({ title: 'Island', added: 10, episodes: [special, first, later] })
  expect(all[1]).toMatchObject({ year: 2026, episodes: [remake] })
  expect(all[2]).toBe(movie)
})
test('a series has its own identity independent of play order and progress', () => {
  const watching = { ...later, position: 100, updated: 10 }
  const paused = { ...first, position: 15, updated: 2 }
  const series = titles([paused, watching, special])[0]
  expect(series.id).toBe(titles([special, later, first])[0].id)
  expect(series.id).not.toBe(watching.id)
  expect(series).not.toHaveProperty('position')
})

test('Hide watched uses the completion flag independently of progress and genre', () => {
  const paused = { ...movie, genres: ['Drama'], position: 15 }
  const fresh = { ...movie, id: 'fresh', genres: ['Comedy'] }
  const finished = { ...paused, id: 'finished', watched: true, position: 0 }
  const rewatch = { ...paused, id: 'rewatch', watched: true }
  const items = [paused, fresh, finished, rewatch]
  expect(filterTitles(items, 'All genres', true)).toEqual([paused, fresh])
  expect(filterTitles(items, 'Drama', true)).toEqual([paused])
  expect(filterTitles(items, 'Drama', false)).toEqual([paused, finished, rewatch])
})

test('Continue watching mixes the three most recent movies and three distinct shows by playback time', () => {
  const films = [2, 4, 6, 8].map((updated) => ({ ...movie, id: 'm' + updated, position: 15, updated }))
  const shows = [1, 3, 5, 7].map((updated) => ({
    ...first,
    id: 's' + updated,
    title: 'Show ' + updated,
    tmdb: updated,
    position: 20,
    updated,
  }))
  const next = { ...shows[3], title: 'Another spelling', id: 'next', season: 2, updated: 9 }
  const items = [...films, ...shows, next, { ...movie, updated: 12, position: 0 }]
  expect(continueWatching(items).map((m) => m.id)).toEqual(['next', 'm8', 'm6', 's5', 'm4', 's3'])
  films[3].dismissed = true
  next.dismissed = true
  expect(continueWatching(items).map((m) => m.id)).toEqual(['m6', 's5', 'm4', 's3', 'm2', 's1'])
  expect(continueWatching(films)).toHaveLength(3)
})

test('Continue watching keeps remakes separate and does not replace a dismissed show with older progress', () => {
  const old = { ...first, position: 15, updated: 1 }
  const recent = { ...later, position: 40, updated: 2, dismissed: true }
  const other = { ...remake, position: 30, updated: 3 }
  expect(continueWatching([old, recent, other])).toEqual([other])
  expect(continueWatching([{ ...old, updated: 4 }, recent, other]).map((m) => m.id)).toEqual(['a', 'd'])
})

test('unnumbered files in a Series folder stay with the series', () => {
  const extra = { ...movie, source_kind: 'series' as const, episode_title: 'Bonus', position: 3, updated: 5 }
  const playing = { ...first, position: 30, updated: 6 }
  expect(titles([extra, playing])).toHaveLength(1)
  expect(continueWatching([extra, playing])).toEqual([playing])
})

test('select the smallest cover that fills the tile at device resolution', () => {
  const key = 'abc'
  expect(tileSource(key, 411, 231)).toBe('/api/artwork/abc/480.jpg')
  expect(tileSource(key, 300, 400)).toBe('/api/artwork/abc/768.jpg')
  expect(tileSource(key, 411, 231, 2)).toBe('/api/artwork/abc/1024.jpg')
  expect(tileSource(key, 1100, 620)).toBe('/api/artwork/abc/original.jpg')
  expect(cover(titles([{ ...first, cover: key, backdrop: 'def' }])[0])).toBe('def')
  expect(cover(titles([{ ...first, cover: key }])[0])).toBe(key)
})

test('autoplay follows numbered episodes of this show across seasons, skipping duplicates and extras', () => {
  const second = { ...first, id: '2', episode: 2, watched: true }
  const extra = { ...later, id: 'extra', episode: null }
  const other = { ...remake, episode: 2 }
  const items = [other, later, extra, { ...first, id: 'copy' }, movie, second, first]
  expect(nextEpisode(items, first)).toBe(second)
  expect(nextEpisode(items, second)).toBe(later)
  for (const end of [later, extra, movie, other]) expect(nextEpisode(items, end)).toBeUndefined()
  const renamed = { ...later, tmdb: 123, title: 'Localized' }
  expect(nextEpisode([renamed, second], { ...first, tmdb: 123 })).toBe(renamed)
})
