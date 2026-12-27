import { expect, test } from 'bun:test'
import { measurements, sampleWindow, seriesPaths, type Usage, type Sample } from '../src/metrics'

const usage: Usage = {
  cpu: 0,
  memory: 4e9,
  total: 16e9,
  sent: 1e6,
  received: 2e6,
  read: 3e6,
  gpu: [{ id: 'gpu', encode: 0, decode: null }],
}
const first = measurements(usage, undefined, 0, [])
const second = measurements({ ...usage, sent: 2e6 }, usage, 2, [])
const third = measurements(usage, usage, 2, [])

test('first reading includes gauges and distinguishes idle, unsupported and pending values', () => {
  expect(first).toMatchObject({ cpu: 0, memory: 4, encode: 0, decode: null, buffer: 0, speed: 0 })
  expect(first.out).toBeUndefined()
  expect(first.incoming).toBeUndefined()
  expect(first.read).toBeUndefined()
  expect(second).toMatchObject({ out: 4, incoming: 0, read: 0 })
  expect(measurements(usage, { ...usage, total: 0 }, 2, []).out).toBeUndefined()
  expect(measurements(usage, usage, 15, []).out).toBeUndefined()
  expect(measurements(usage, { ...usage, read: 5e6 }, 2, []).read).toBeNull()
})

test('lines grow within the time range and averages only use recorded values', () => {
  const view = { first: 0, last: 100 }
  const samples = [first, second, third].map((metrics, i) => ({ time: 96 + i * 2, nodes: { host: metrics } }))
  const { stats, points } = sampleWindow(view, samples, 'host')
  expect(stats.out).toEqual({ count: 2, sum: 4, peak: 4 })
  expect(stats.cpu?.count).toBe(3)
  expect(stats.decode).toBeUndefined()
  const project = (v: number) => v / 100
  expect(seriesPaths(points.slice(0, 2), 'out', project, project)).toEqual([])
  expect(seriesPaths(points, 'out', project, project)).toMatchObject([{ left: '980.00', right: '1000.00' }])
  expect(sampleWindow(view, [], 'host').current).toBeUndefined()
  expect(sampleWindow({ ...view, last: 98 }, samples, 'host').current?.out).toBe(4)
})

test('worker reconnects and stream interruptions leave gaps in the plot', () => {
  const samples: Sample[] = [0, 2, 4, 6, 8, 24, 26].map((time) => ({
    time,
    nodes: time === 4 ? {} : { host: third },
  }))
  const { points } = sampleWindow({ first: 0, last: 30 }, samples, 'host')
  expect(
    seriesPaths(
      points,
      'cpu',
      (v) => v / 30,
      (v) => v,
    ),
  ).toHaveLength(3)
})

test('a full day bounds the SVG but preserves peaks between drawn samples', () => {
  const samples = Array.from({ length: 43200 }, (_, i) => ({
    time: i * 2,
    nodes: { host: { ...third, cpu: i === 3 ? 92 : 1 } },
  }))
  const { points, stats } = sampleWindow({ first: 0, last: 86400 }, samples, 'host')
  expect(points.length).toBeLessThanOrEqual(301)
  expect(stats.cpu?.peak).toBe(92)
  expect(stats.cpu?.count).toBe(43200)
})
