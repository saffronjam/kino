import { Fragment, type ReactNode } from 'react'
import type { Media } from '../src/api'
import { audioParts, codecLabel, containerLabel } from '../src/media-labels'

export function Metadata({ parts }: { parts: ReactNode[] }) {
  return (
    <span className="metadata">
      {parts.filter(Boolean).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span>{part}</span>
        </Fragment>
      ))}
    </span>
  )
}

export function VideoSpecs({ media }: { media: Media }) {
  return (
    <Metadata
      parts={[media.width + ' × ' + media.height, codecLabel(media.video), containerLabel(media.container)]}
    />
  )
}

export function audioTracks(tracks: Media['audio']) {
  return tracks.map((track) => <Metadata key={track.index} parts={audioParts(track)} />)
}

export function TrackSummary({ values, limit }: { values: ReactNode[]; limit: number }) {
  return values.length
    ? values.slice(0, limit).map((value, i) => (
        <Fragment key={i}>
          {i > 0 && ', '}
          {value}
        </Fragment>
      ))
    : 'None'
}
