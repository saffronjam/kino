import { describe, expect, test } from 'bun:test'
import { activeCues } from '../src/captions'
import { move } from '../src/settings'

describe('captions', () => {
  const cues = [
    { start: 0, end: 2.2, text: 'left' },
    { start: 2, end: 3, text: 'right' },
  ]
  test('stacks by start time', () => expect(activeCues(cues, 2, 'Stack both')).toEqual(cues))
  test('trims 200ms overlaps', () => expect(activeCues(cues, 2, 'Trim brief overlaps')).toEqual([cues[1]]))
  test('does not reintroduce a replaced line', () =>
    expect(activeCues([{ ...cues[0], end: 6 }, cues[1]], 4, 'Newest only')).toEqual([]))
})
test('encoder order is configurable', () =>
  expect(move(['NVENC', 'QSV', 'CPU'], 2, 0)).toEqual(['CPU', 'NVENC', 'QSV']))
