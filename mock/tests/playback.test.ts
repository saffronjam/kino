import { describe, expect, test } from 'bun:test'
import { activeCues } from '../src/captions'
import { defaultConfig, eligibleEncoders, move, normalizeConfig, type Config } from '../src/settings'
import { bitrate, machines, measures } from '../src/samples'

describe('encoder selection for new streams', () => {
  const home = machines[0]
  const dual = machines[2]
  const policy: Config = {
    ...defaultConfig,
    enabled: ['CPU', 'QSV', 'NVENC'],
    order: ['NVENC', 'QSV', 'CPU'],
  }

  test('hardware detection and old fallback settings never enable encoding', () => {
    const saved = { streams: '1', encoder: 'Automatic', fallback: true }
    expect(eligibleEncoders(dual, defaultConfig, [])).toEqual([])
    expect(eligibleEncoders(dual, normalizeConfig(saved), [])).toEqual([])
  })
  test('the configured order wins even when software comes first', () => {
    expect(eligibleEncoders(dual, policy, [])).toEqual(policy.order)
    const reordered = { ...policy, order: move(policy.order, 2, 0) }
    expect(eligibleEncoders(dual, reordered, [])).toEqual(['CPU', 'NVENC', 'QSV'])
    expect(eligibleEncoders(home, policy, [])).toEqual(['QSV', 'CPU'])
  })
  test('unavailable and denied codecs are skipped independently per encoder', () => {
    const off = ['dual-001:NVENC:h264', 'home-001:QSV:h264']
    expect(eligibleEncoders(dual, policy, off)).toEqual(['QSV', 'CPU'])
    expect(eligibleEncoders(dual, policy, off, 'av1')).toEqual(['NVENC'])
    expect(eligibleEncoders(home, { ...policy, enabled: ['QSV', 'NVENC'] }, off)).toEqual([])
  })
})

describe('simultaneous subtitle cues', () => {
  const cues = [
    { start: 0, end: 3.2, text: 'First' },
    { start: 3, end: 6, text: 'Second' },
    { start: 4, end: 5, text: 'Third' },
  ]
  const at = (time: number, policy: string) => activeCues(cues, time, policy).map((c) => c.text)
  test('stack is ordered and cue end times are exclusive', () => {
    expect(at(3, 'Stack both')).toEqual(['First', 'Second'])
    expect(at(3.2, 'Stack both')).toEqual(['Second'])
    expect(at(6, 'Stack both')).toEqual([])
  })
  test('trim removes overlaps up to 200ms and preserves simultaneous speech', () => {
    expect(at(3, 'Trim brief overlaps')).toEqual(['Second'])
    expect(at(4, 'Trim brief overlaps')).toEqual(['Second', 'Third'])
  })
  test('newest replaces earlier cues without bringing them back', () => {
    expect(at(4, 'Newest only')).toEqual(['Third'])
    expect(at(5.5, 'Newest only')).toEqual([])
  })
})

test('chart totals follow session rates and current job load', () => {
  const sample = measures(17, machines[0], 4)
  expect(sample.out).toBeCloseTo(bitrate(17, 0) + bitrate(17, 1))
  expect(sample.cpu).toBeGreaterThan(measures(17, machines[0], 0).cpu)
  expect(measures(-700, machines[0], 0).encode).toBe(0)
})
