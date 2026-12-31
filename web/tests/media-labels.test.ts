import { expect, test } from 'bun:test'
import {
  audioParts,
  audioOptions,
  codecLabel,
  containerLabel,
  languageLabel,
  subtitleLabel,
} from '../src/media-labels'

test('playback labels use readable codec names and omit unknown audio languages', () => {
  const track = { language: 'eng', codec: 'aac', channels: 2, index: 1 }
  expect(audioParts(track)).toEqual(['English', 'AAC', '2 ch'])
  expect(audioParts({ ...track, language: 'und', codec: 'eac3' })).toEqual(['E-AC-3', '2 ch'])
  expect(codecLabel('hevc')).toBe('HEVC')
  expect(codecLabel('ac3')).toBe('AC-3')
  expect(containerLabel('mkv')).toBe('MKV')
  expect(codecLabel('hevc10')).toBe('HEVC 10-bit')
  expect(codecLabel('vp9')).toBe('VP9')
  expect(containerLabel('webm')).toBe('WebM')
})

test('subtitle labels distinguish embedded tracks and retain language names', () => {
  expect(subtitleLabel('en · track 2')).toBe('English (Track 2)')
  expect(subtitleLabel('sv')).toBe('Swedish')
  expect(subtitleLabel('und · track 1')).toBe('Embedded (Track 1)')
  expect(subtitleLabel('English (SDH)')).toBe('English (SDH)')
})

test('media language names cover two and three letter codes, regions and free text', () => {
  expect(languageLabel(' ENG ')).toBe('English')
  expect(languageLabel('jpn')).toBe('Japanese')
  expect(languageLabel('swe')).toBe('Swedish')
  expect(languageLabel('de')).toBe('German')
  expect(languageLabel('pt_BR')).toBe('Portuguese (Brazil)')
  expect(languageLabel('Director commentary')).toBe('Director commentary')
  expect(languageLabel('und')).toBe('')
})

test('audio choices keep track order and distinguish otherwise identical tracks', () => {
  const track = { language: 'eng', codec: 'ac3', channels: 6, index: 1 }
  const japanese = { ...track, language: 'jpn', channels: 2, index: 2 }
  expect(audioOptions([track, japanese])).toEqual([
    { label: 'English', detail: ['AC-3', '6 ch'] },
    { label: 'Japanese', detail: ['AC-3', '2 ch'] },
  ])
  expect(
    audioOptions([track, { ...track, language: 'en' }, { ...track, language: 'und' }]).map((t) => t.label),
  ).toEqual(['English 1', 'English 2', 'Track 3'])
})
