import { expect, test } from 'bun:test'
import { localTimestamp, localTime } from '../src/date-time'

test('timestamps use local ISO dates and a 24-hour clock in winter and summer', () => {
  const midnight = new Date(2026, 0, 2, 0, 1, 2).getTime()
  const afternoon = new Date(2026, 6, 2, 15, 8, 9).getTime()
  expect(localTimestamp(midnight)).toBe('2026-01-02 00:01:02')
  expect(localTimestamp(afternoon)).toBe('2026-07-02 15:08:09')
  expect(localTime(afternoon)).toBe('15:08:09')
})
