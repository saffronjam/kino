import { Metadata } from './metadata'
import { Check } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import type { Media } from '../src/api'
import { audioOptions } from '../src/media-labels'

const bitrates: Record<string, string> = {
  '2160p': '25 Mbps',
  '1080p': '10 Mbps',
  '720p': '4 Mbps',
  '480p': '1.5 Mbps',
}

export function StreamOptions({
  heading: Heading,
  options,
  quality,
  tracks,
  audio,
  change,
  close,
}: {
  heading: 'h2' | 'h3'
  options: string[]
  quality: string
  tracks: Media['audio']
  audio: number
  change: (choice: { quality: string } | { audio: number }) => void
  close: () => void
}) {
  const languages = useMemo(() => audioOptions(tracks), [tracks])
  function option(label: string, detail: ReactNode, choice: { quality: string } | { audio: number }) {
    const active = 'quality' in choice ? quality === choice.quality : audio === choice.audio
    return (
      <button
        key={'quality' in choice ? choice.quality : choice.audio}
        className="stream-option"
        aria-pressed={active}
        onClick={() => {
          if (!active) change(choice)
          close()
        }}
      >
        <span>{label}</span>
        {active && <Check size={16} aria-hidden="true" />}
        {detail && <small>{detail}</small>}
      </button>
    )
  }
  return (
    <>
      <Heading>Playback quality</Heading>
      {['Auto', ...options].map((q) => option(q, bitrates[q], { quality: q }))}
      {tracks.length > 1 && (
        <>
          <Heading>Audio</Heading>
          {languages.map(({ label, detail }, i) => option(label, <Metadata parts={detail} />, { audio: i }))}
        </>
      )}
    </>
  )
}
