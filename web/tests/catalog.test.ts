import { expect, test } from 'bun:test'
import type { Media } from '../src/api'
import { episodesFor, titles } from '../src/catalog'

const first = {
  id: 'a',
  title: 'Island',
  year: 2024,
  season: 1,
  episode: 1,
  position: 0,
  added: 1,
  updated: 0,
} as Media
const later = { ...first, id: 'b', season: 2, added: 10 }
const special = { ...first, id: 'c', episode: 0 }
const remake = { ...first, id: 'd', year: 2026 }
const movie = { ...first, id: 'e', episode: null, season: null }

test('one entry per series, sorted episodes and separate movies and remakes', () => {
  const items = [later, first, special, remake, movie]
  expect(titles(items).map((m) => m.id)).toEqual(['c', 'd', 'e'])
  expect(episodesFor(first, items)).toEqual([special, first, later])
  expect(episodesFor(movie, items)).toEqual([])
  expect(titles(items)[0].added).toBe(10)
})
test('series opens on the most recently watched unfinished episode', () => {
  const watching = { ...later, position: 100, updated: 10 }
  const paused = { ...first, position: 15, updated: 2 }
  expect(titles([paused, watching, special])[0].id).toBe(watching.id)
  expect(titles([watching, special, paused])[0].id).toBe(watching.id)
})
