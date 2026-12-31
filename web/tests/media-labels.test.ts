import { expect, test } from 'bun:test'
import { audioLabel, codecLabel, containerLabel, subtitleLabel } from '../src/media-labels'

test('playback labels use readable codec names and omit unknown audio languages', () => {
  const track = { language: 'eng', codec: 'aac', channels: 2, index: 1 }
  expect(audioLabel(track)).toBe('Eng · AAC · 2 ch')
  expect(audioLabel({ ...track, language: 'und', codec: 'eac3' })).toBe('E-AC-3 · 2 ch')
  expect(codecLabel('hevc')).toBe('HEVC')
  expect(codecLabel('ac3')).toBe('AC-3')
  expect(containerLabel('mkv')).toBe('MKV')
  expect(codecLabel('hevc10')).toBe('HEVC 10-bit')
  expect(codecLabel('vp9')).toBe('VP9')
  expect(containerLabel('webm')).toBe('WebM')
})

test('subtitle labels distinguish embedded tracks and retain language names', () => {
  expect(subtitleLabel('en · track 2')).toBe('Eng · Track 2')
  expect(subtitleLabel('sv')).toBe('Swe')
  expect(subtitleLabel('und · track 1')).toBe('Embedded · Track 1')
  expect(subtitleLabel('English (SDH)')).toBe('English (SDH)')
})
