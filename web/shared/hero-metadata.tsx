import { duration, episode, type Media } from '../src/api'

export function HeroMetadata({ media, tv = false }: { media: Media; tv?: boolean }) {
  const number = episode(media)
  const genres = tv ? media.genres.slice(0, 3) : media.genres
  return (
    <div className="meta">
      <span className="meta-facts">
        {number && <span>{number}</span>}
        {media.year && <span>{media.year}</span>}
        <span>{duration(media.duration)}</span>
        {media.hdr && <span className="hdr">HDR</span>}
      </span>
      {genres.length > 0 && (
        <span className="meta-genres">
          {genres.map((genre) => (
            <span key={genre}>{genre}</span>
          ))}
        </span>
      )}
    </div>
  )
}
