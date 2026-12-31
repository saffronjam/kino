import { Captions, Image, Laptop, Layers, ScanSearch, Tv } from 'lucide-react'

export const streams = [
  {
    id: 'interstellar',
    device: 'Living room',
    client: 'Samsung TV',
    icon: Tv,
    direct: true,
    start: 6138,
    rate: 62.4,
    reason: 'The TV supports the original video and audio tracks.',
    source: 'HEVC Main 10\u{2003}4K HDR',
    output: 'Original quality',
    audio: 'E-AC-3 5.1\u{2003}Direct',
    subs: 'Swedish\u2003SRT',
  },
  {
    id: 'severance',
    device: 'Desktop',
    client: 'Chrome',
    icon: Laptop,
    direct: false,
    start: 1062,
    rate: 8.2,
    reason: 'This browser can’t decode the original HEVC video.',
    source: 'HEVC Main 10\u{2003}4K HDR',
    output: 'H.264\u{2003}1080p',
    audio: 'AAC stereo\u{2003}Direct',
    subs: 'English\u2003WebVTT',
  },
]
export const jobs = [
  { name: 'Scan library', source: 'Movies and series', icon: ScanSearch, total: 1642, start: 1283 },
  { name: 'Match metadata', source: 'TMDB', icon: Layers, total: 1440, start: 842 },
  { name: 'Generate seek previews', source: 'FFmpeg', icon: Image, total: 1642, start: 621 },
  { name: 'Find subtitles', source: 'Swedish from OpenSubtitles', icon: Captions, total: 1540, start: 1420 },
]
export const issues = [
  {
    file: 'The.Thing.1080p.mkv',
    reason: 'Two possible matches',
    options: ['The Thing (1982)', 'The Thing (2011)'],
  },
  {
    file: 'Dark.S01E01.mkv',
    reason: 'No Swedish subtitles found',
    options: ['Use English subtitles', 'Retry Swedish download'],
  },
]
// sessionEncoder describes the existing Desktop stream, independent of policy for new streams.
export const machines = [
  {
    name: 'home-001',
    hardware: ['QSV'],
    sessionEngine: 'Intel Quick Sync',
    sessionEncoder: 'QSV',
    gpu: 'Intel UHD Graphics',
    memory: 16,
    sessionSpeed: '2.8×',
    driver: 'Intel media driver',
    device: '/dev/dri/renderD128',
  },
  {
    name: 'dev-001',
    hardware: ['NVENC'],
    sessionEngine: 'NVIDIA NVENC',
    sessionEncoder: 'NVENC',
    gpu: 'NVIDIA GeForce RTX',
    memory: 32,
    sessionSpeed: '4.6×',
    driver: 'NVIDIA driver',
    device: '/dev/nvidia0',
  },
  {
    name: 'dual-001',
    hardware: ['QSV', 'NVENC'],
    sessionEngine: 'Intel Quick Sync',
    sessionEncoder: 'QSV',
    gpu: 'Intel UHD Graphics + NVIDIA GeForce RTX',
    memory: 32,
    sessionSpeed: '2.8×',
    driver: 'Intel media driver, NVIDIA driver',
    device: '/dev/dri/renderD128, /dev/nvidia0',
  },
]
export type Machine = (typeof machines)[number]
export const displayTime = (time: number) => new Date(time).toLocaleTimeString('en-GB')
// The two open sessions are already in progress when the mock starts.
// All charts and session rows sample the same deterministic two-second clock.
function noise(tick: number, salt: number) {
  const x = Math.sin(tick * 71.813 + salt * 107.19) * 43758.5453
  return x - Math.floor(x) - 0.5
}
export function bitrate(tick: number, i: number) {
  const stream = streams[i]
  if (tick * 2 < -stream.start) return 0
  const burst = tick % 43 === 0 ? 0.14 : 0
  const variation = noise(tick, i) * 0.095 + noise(Math.floor(tick / 8), i + 2) * 0.13 + burst
  return +(stream.rate * (1 + variation)).toFixed(1)
}

export function measures(tick: number, machine: Machine, jobLoad: number) {
  const living = bitrate(tick, 0)
  const desktop = bitrate(tick, 1)
  const encoding = desktop > 0
  const intel = machine.sessionEncoder === 'QSV'
  const spike = tick % 53 === 0 ? 1 : 0
  const cpu = 3 + noise(tick, 7) * 2 + (encoding ? 4 : 0) + jobLoad * (2.4 + noise(tick, 2) * 1.5) + spike * 8
  const encode = encoding ? (intel ? 26 : 15) + noise(tick, 3) * 8 + noise(Math.floor(tick / 15), 4) * 7 : 0
  const decode = encoding ? encode * 0.68 + noise(tick, 1) * 4 : 0
  const memory =
    (machine.memory === 32 ? 3.8 : 2.4) +
    (encoding ? 0.85 : 0) +
    jobLoad * 0.19 +
    noise(Math.floor(tick / 30), 5) * 0.24
  const read = (living + desktop) / 8 + jobLoad * (3.3 + noise(tick, 9) * 5) + spike * 11
  const write = 0.5 + jobLoad * (0.9 + noise(tick, 8) * 1.6) + desktop / 8
  const speed = encoding ? parseFloat(machine.sessionSpeed) + noise(tick, 6) * 0.5 - jobLoad * 0.035 : 0
  const buffer = encoding
    ? Math.min((tick * 2 + streams[1].start) * speed, 120 + noise(Math.floor(tick / 4), 11) * 11)
    : 0
  return { out: living + desktop, living, desktop, cpu, encode, decode, memory, read, write, speed, buffer }
}
export type Metrics = ReturnType<typeof measures>
