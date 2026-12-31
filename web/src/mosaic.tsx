import { Metadata } from '../shared/metadata'
import { ArtworkImage } from './artwork'
import { useState } from 'react'
import { Check, Play } from 'lucide-react'
import { duration, episode } from './api'
import { cover, titleLink, type Title } from './catalog'
import { WatchProgress } from './watch-progress'
import { useWatchMenu, type ChangeProgress } from './watch-menu'

export function Mosaic({
  items,
  heading,
  change,
  resume = false,
}: {
  items: Title[]
  heading?: string
  change: ChangeProgress
  resume?: boolean
}) {
  const [pending, setPending] = useState<string>()
  const { bind, menu } = useWatchMenu(async (ids, action) => {
    if (action !== 'dismiss') return change(ids, action)
    setPending(ids[0])
    try {
      await change(ids, action)
    } finally {
      setPending(undefined)
    }
  }, resume)
  if (!items.length) return null
  return (
    <section>
      {heading && <h2>{heading}</h2>}
      <div className="mosaic-grid">
        {items.map((m) => {
          const series = 'episodes' in m
          const links = (
            <>
              <a className="mosaic-photo" href={titleLink(m)} {...bind(m)}>
                <ArtworkImage lazy imageKey={cover(m)} size="tile" />
                <div>
                  <strong>{m.title}</strong>
                  <small>
                    <Metadata
                      parts={[
                        series ? m.year : episode(m) || m.year,
                        series
                          ? m.episodes.length + (m.episodes.length === 1 ? ' episode' : ' episodes')
                          : resume
                            ? duration(m.duration - m.position) + ' left'
                            : duration(m.duration),
                      ]}
                    />
                  </small>
                </div>
                {resume && !series && <WatchProgress media={m} />}
                {!resume && (series ? m.episodes.every((e) => e.watched) : m.watched) && (
                  <Check className="episode-check" role="img" aria-label="Watched" strokeWidth={3} />
                )}
              </a>
              {!series && (
                <a {...bind(m)} className="view-play" href={'#play/' + m.id} aria-label={'Play ' + m.title}>
                  <Play fill="currentColor" />
                </a>
              )}
            </>
          )
          return (
            <article
              key={m.id}
              data-prepare={series ? undefined : m.id}
              aria-busy={pending === m.id || undefined}
              className={resume ? 'watching-card' : undefined}
            >
              {resume ? <div className="resume-motion">{links}</div> : links}
            </article>
          )
        })}
      </div>
      {menu}
    </section>
  )
}
