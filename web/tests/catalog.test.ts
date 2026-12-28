import { expect, test } from 'bun:test'
import type { Media } from '../src/api'
import { titles } from '../src/catalog'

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
