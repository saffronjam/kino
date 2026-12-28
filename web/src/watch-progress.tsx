import type { Media } from './api'

export function WatchProgress({ media }: { media: Media }) {
  const { position, duration } = media
  if (position <= 0 || position >= duration) return null
  const percent = (100 * position) / duration
  return (
    <span
      className="progress watch-progress"
      role="progressbar"
      aria-label="Watched"
      aria-valuenow={Math.round(percent)}
    >
      <span style={{ width: percent + '%' }} />
    </span>
  )
}
