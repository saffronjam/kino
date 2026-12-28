import { useEffect, useRef, useState } from 'react'
import { Check, Play, RotateCcw, ArrowLeft, ArrowDownAZ, SlidersHorizontal, CircleMinus } from 'lucide-react'
import { duration, episode, type Media } from '../src/api'
import { cover, episodeName, type Title, type Series } from '../src/catalog'
import { WatchProgress } from '../src/watch-progress'
import type { TVClient } from './client'

export function Photo({ item, client }: { item: Title; client: TVClient }) {
  const ref = useRef<HTMLImageElement>(null)
  const path = cover(item)
  useEffect(() => {
    const image = ref.current
    if (!image || !path) return
    // Release decoded artwork as it scrolls off a TV's limited memory.
    let src = '',
      generation = 0,
      visible = false
    const release = () => {
      ++generation
      image.removeAttribute('src')
      if (src) URL.revokeObjectURL(src)
      src = ''
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const next = entries[entries.length - 1].isIntersecting
        if (visible === next) return
        visible = next
        if (!visible) {
          release()
          return
        }
        const current = ++generation
        client
          .asset(path)
          .then((blob) => {
            if (current !== generation) return
            src = URL.createObjectURL(blob)
            image.src = src
          })
          .catch(() => {})
      },
      { rootMargin: '500px' },
    )
    observer.observe(image)
    return () => {
      observer.disconnect()
      release()
    }
  }, [client, path])
  return <img alt="" ref={ref} />
}

type GridProps = { client: TVClient; items: Title[]; select: (m: Title) => void }
export function Gallery({
  client,
  items,
  select,
  title,
  watching = false,
}: GridProps & { title?: string; watching?: boolean }) {
  if (!items.length) return null
  return (
    <section>
      {title && <h2>{title}</h2>}
      <div
        className={
          watching
            ? 'tiles watching' + (items.length >= 3 ? ' mosaic' : '') + (items.length === 3 ? ' trio' : '')
            : 'tiles'
        }
      >
        {items.map((m) => {
          const series = 'episodes' in m
          const info = series
            ? m.episodes.length + (m.episodes.length === 1 ? ' episode' : ' episodes')
            : [
                episode(m) || m.year,
                watching ? duration(m.duration - m.position) + ' left' : duration(m.duration),
              ]
                .filter(Boolean)
                .join(' · ')
          return (
            <button
              key={m.id}
              data-id={(title || 'browse') + m.id}
              className="tile"
              onClick={() => select(m)}
            >
              <Photo item={m} client={client} />
              <div>
                <strong>{m.title}</strong>
                <small>{info}</small>
              </div>
              {watching && !series && (
                <>
                  <span className="play-mark">
                    <Play fill="currentColor" />
                  </span>
                  <WatchProgress media={m} />
                </>
              )}
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function Browse({ items, client, select }: GridProps) {
  const [sort, order] = useState(0),
    [filter, set] = useState('')
  const genres = Array.from(new Set(items.flatMap((m) => m.genres || []))).sort()
  const list = filter ? items.filter((m) => m.genres?.includes(filter)) : [...items]
  list.sort((a, b) =>
    sort === 1
      ? a.title.localeCompare(b.title)
      : sort === 2
        ? (b.year || 0) - (a.year || 0)
        : b.added - a.added,
  )
  return (
    <>
      <div className="tools">
        <button onClick={() => order((sort + 1) % 3)}>
          <ArrowDownAZ />
          {['Recently added', 'A–Z', 'Release year'][sort]}
        </button>
        {genres.length > 0 && (
          <button onClick={() => set(genres[genres.indexOf(filter) + 1] || '')}>
            <SlidersHorizontal />
            {filter || 'All genres'}
          </button>
        )}
      </div>
      {list.length ? <Gallery items={list} client={client} select={select} /> : <p>No titles here yet.</p>}
    </>
  )
}

export function Episodes({
  show,
  client,
  select,
  back,
}: {
  show: Series
  client: TVClient
  select: (m: Media) => void
  back: () => void
}) {
  const seasons = Array.from(new Set(show.episodes.map((m) => m.season)))
  return (
    <>
      <button className="back" onClick={back}>
        <ArrowLeft /> Series
      </button>
      <h1>{show.title}</h1>
      {seasons.map((season) => {
        const list = show.episodes.filter((m) => m.season === season)
        return (
          <section key={season}>
            <h2>
              Season {season}
              <small>
                {list.filter((m) => m.watched).length} of {list.length} watched
              </small>
            </h2>
            <div className="tiles episodes">
              {list.map((m) => (
                <button key={m.id} data-id={m.id} onClick={() => select(m)}>
                  <div className="still" data-watched={m.watched}>
                    <Photo client={client} item={m} />
                    {m.watched ? (
                      <span className="check">
                        <Check />
                      </span>
                    ) : (
                      <WatchProgress media={m} />
                    )}
                  </div>
                  <strong>
                    {m.episode_title ? m.episode + '. ' : ''}
                    {episodeName(m)}
                  </strong>
                  <small>{duration(m.duration)}</small>
                </button>
              ))}
            </div>
          </section>
        )
      })}
    </>
  )
}
export function Details({
  media: m,
  client,
  play,
  back,
  dismiss,
}: {
  media: Media
  client: TVClient
  play: (start: number) => void
  back: () => void
  dismiss: () => void
}) {
  return (
    <article className="details">
      <Photo client={client} item={m} />
      <button className="back" onClick={back}>
        <ArrowLeft /> Back
      </button>
      <div>
        {m.episode != null && (
          <p>
            {m.title} · {episode(m)}
          </p>
        )}
        <h1>{m.episode != null ? episodeName(m) : m.title}</h1>
        <small>{[m.year, duration(m.duration), ...m.genres.slice(0, 3)].filter(Boolean).join(' · ')}</small>
        <p>{m.overview}</p>
        <div className="tools">
          <button className="primary" data-start onClick={() => play(m.position)}>
            <Play fill="currentColor" />
            {m.position > 0 ? 'Resume' : 'Play'}
          </button>
          {m.position > 0 && (
            <button onClick={() => play(0)}>
              <RotateCcw />
              Restart
            </button>
          )}
          {m.position > 0 && !m.dismissed && (
            <button onClick={dismiss}>
              <CircleMinus />
              Remove from Continue watching
            </button>
          )}
        </div>
        {m.position > 0 && <small>{duration(m.duration - m.position)} left</small>}
      </div>
    </article>
  )
}
