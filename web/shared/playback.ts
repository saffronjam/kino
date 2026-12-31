import type { Stream } from '../src/api'
import type { Cue } from '../src/captions'
export class PlaybackExpired extends Error {}

export type Plan = {
  handedOff?: boolean
  stream: Stream
  url: string
  offset: number
  options: string[]
  height: number
  kbps: number
}

// Only the range containing the playhead can be played without another wait.
export function bufferedAhead(ranges: TimeRanges, at: number) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= at && at < ranges.end(i)) return ranges.end(i) - at
  }
  return 0
}

const seconds = (s: string) => s.split(':').reduce((n, x) => n * 60 + Number(x), 0)
export function vtt(text: string): Cue[] {
  return text
    .replaceAll('\r', '')
    .split(/\n\n+/)
    .flatMap((block) => {
      const lines = block.split('\n'),
        i = lines.findIndex((l) => l.includes(' --> '))
      if (i < 0) return []
      const [a, b] = lines[i].split(' --> ')
      return [
        {
          start: seconds(a),
          end: seconds(b.split(' ')[0]),
          text: lines
            .slice(i + 1)
            .join('\n')
            .replace(/<[^>]+>/g, '')
            .replaceAll('&amp;', '&')
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>'),
        },
      ]
    })
    .sort((a, b) => a.start - b.start)
}
