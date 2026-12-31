import { startRegistration, startAuthentication } from '@simplewebauthn/browser'
import { PlaybackExpired } from '../shared/playback'
import { localTimestamp } from './date-time'
import type { Preferences } from './settings'
export type Account = {
  serverVersion: string
  user: { id: string; name: string; admin: boolean }
  devices?: [string, string, number][]
  current: string
  keys: [string, string, number][]
  sessions: [string, string, number][]
  prefs: Preferences
}
export type SourceKind = 'movies' | 'series'
export type Library = { items: Media[]; busy: boolean; sourceKinds: SourceKind[] }
export type Media = {
  id: string
  title: string
  overview: string
  year: number | null
  season: number | null
  source_kind: SourceKind
  episode: number | null
  episode_title?: string
  backdrop?: string | null
  tmdb?: number | null
  watched?: boolean
  genres: string[]
  duration: number
  position: number
  updated: number
  dismissed: boolean
  added: number
  width: number
  height: number
  video: string
  hdr: boolean
  audio: { index: number; language: string; codec: string; channels: number }[]
  subtitles: string[]
  container: string
  bitrate: number
  cover?: string | null
  sheets: number
  issue: string
}
type Segment = { start: number; end: number; method: 'named' | 'recurring' | 'audio' }
export type Stream = {
  preparation?: { started: number; ready: boolean }
  segments?: { intro?: Segment; credits?: Segment }
  playout: string
  id: string
  media: string
  cover?: string | null
  job: string
  name: string
  worker: string
  device: string
  title: string
  position: number
  duration: number
  bytes: number
  source_bytes: number
  upload_bytes: number
  pipeline: {
    decision: string
    container: string
    video: string
    height: number
    hdr: boolean
    audio: string
    channels: number
    copy_video: boolean
    copy_audio: boolean
    output_height: number
    video_kbps: number
    worker_name: string
    encoder: string
    filters: string
    shared: boolean
  }
  opened: number
  mode: string
  quality: string
  reason: string
  speed: number
  buffer: number
  seconds: number
  state: string
  error: string
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(
    '/api/' + path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          keepalive: path === 'heartbeat' || path === 'prepare',
        },
  )
  if (path === 'heartbeat' && r.status === 410) throw new PlaybackExpired()
  const data = await r.json()
  if (!r.ok) {
    if (r.status === 401 && path !== 'finish') window.dispatchEvent(new Event('signedout'))
    throw new Error(data.error || 'Request failed')
  }
  return data
}
export async function passkey(params: object) {
  type Options = {
    publicKey: Parameters<typeof startRegistration>[0]['optionsJSON'] &
      Parameters<typeof startAuthentication>[0]['optionsJSON']
    challengeId: string
  }
  const { publicKey, challengeId } = await api<Options>('start', params)
  const credential =
    'login' in params
      ? await startAuthentication({ optionsJSON: publicKey })
      : await startRegistration({ optionsJSON: publicKey })
  return api('finish', { challengeId, credential })
}
export function message(e: unknown) {
  return e instanceof DOMException && e.name === 'NotAllowedError'
    ? 'Passkey request cancelled or timed out.'
    : e instanceof Error
      ? e.message
      : 'Something went wrong'
}
export const isSeriesItem = (m: Media) => m.source_kind === 'series'
export const episode = (m: Media) =>
  m.episode == null ? '' : (m.season == null ? '' : 'S' + m.season + ' ') + 'E' + m.episode
export function duration(seconds: number) {
  const mins = Math.ceil(seconds / 60)
  return seconds < 60
    ? Math.ceil(seconds) + 's'
    : (mins >= 60 ? Math.floor(mins / 60) + 'h ' : '') + (mins % 60) + 'm'
}
export const date = (seconds: number) => localTimestamp(seconds * 1000)
