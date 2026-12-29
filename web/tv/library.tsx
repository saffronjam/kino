import { useLayoutEffect, useRef, useState } from 'react'
import { Check, Play, RotateCcw, ArrowLeft, ArrowDownAZ, SlidersHorizontal, CircleMinus } from 'lucide-react'
import { duration, episode, isSeriesItem, type Media } from '../src/api'
import { cover, episodeName, filterTitles, type Title, type Series } from '../src/catalog'
import { HideWatched } from '../shared/hide-watched'
import { Dropdown } from '../src/dropdown'
import { WatchProgress } from '../src/watch-progress'
import type { TVClient } from './client'

// Share one observer per scroll surface. Load the next row before the viewer
// reaches it, without keeping the whole library decoded.
const visibility = new WeakMap<Element, (visible: boolean) => void>()
const observers = new WeakMap<Element, IntersectionObserver>()
function observe(el: Element, notify: (visible: boolean) => void) {
  const root = el.closest('.tab-stack > div') || document.documentElement
  let observer = observers.get(root)
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting)
      },
      { root: root === document.documentElement ? null : root, rootMargin: '350px' },
    )
    observers.set(root, observer)
  }
  visibility.set(el, notify)
  observer.observe(el)
  return () => {
    observer.unobserve(el)
    visibility.delete(el)
  }
}

export function Photo({ item, client }: { item: Title; client: TVClient }) {
  const ref = useRef<HTMLImageElement>(null)
  const path = cover(item)
  useLayoutEffect(() => {
    const image = ref.current
    if (!image || !path) return
    let release: (() => void) | undefined
    const update = (visible: boolean) => {
      if (visible) {
        release ??= client.artwork.acquire(path, (src) => {
          image.src = src
        })
      } else {
        image.removeAttribute('src')
        release?.()
        release = undefined
      }
    }
    if (client.artwork.has(path)) update(true)
    const stop = observe(image, update)
    return () => {
      stop()
      update(false)
    }
  }, [client, path])
  return <img alt="" decoding="async" ref={ref} onError={(e) => e.currentTarget.removeAttribute('src')} />
}

type GridProps = { client: TVClient; items: Title[]; select: (m: Title) => void; restore?: string }
// Render six rows at a time, including the row to focus when leaving Details.
const batch = 24
export function Gallery({
  client,
  items,
  select,
  restore,
  title,
  watching = false,
}: GridProps & { title?: string; watching?: boolean }) {
  const prefix = title || 'browse'
  const [limit, extend] = useState(() => {
    const index = restore ? items.findIndex((m) => prefix + m.id === restore) : -1
    return Math.max(1, Math.ceil((index + 1) / batch)) * batch
  })
  const edge = useRef<HTMLButtonElement>(null)
  const more = limit < items.length
  useLayoutEffect(() => {
    if (!edge.current || !more) return
    return observe(edge.current, (visible) => {
      if (visible) extend(limit + batch)
    })
  }, [limit, more, items])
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
        {items.slice(0, limit).map((m, i) => {
          const series = 'episodes' in m
          const info = series
            ? m.episodes.length + (m.episodes.length === 1 ? ' episode' : ' episodes')
            : [
                episode(m) || m.year,
                watching ? duration(m.duration - m.position) + ' left' : duration(m.duration),
              ]
                .filter(Boolean)
                .join(' · ')
          const tile = (
            <button
              key={m.id}
              ref={i === limit - 1 ? edge : undefined}
              data-id={prefix + m.id}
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
          return watching ? (
            <div className="resume-slot" key={m.id}>
              <div className="resume-motion">{tile}</div>
            </div>
          ) : (
            tile
          )
        })}
      </div>
    </section>
  )
}

export function Browse({ items, client, select, restore, movies }: GridProps & { movies?: boolean }) {
  const [order, sort] = useState('Recently added')
  const [genre, filter] = useState('All genres')
  const [hideWatched, setHideWatched] = useState(false)
  if (!items.length) return <p>No titles here yet.</p>
  const genres = Array.from(new Set(items.flatMap((m) => m.genres || []))).sort()
  const active = genres.includes(genre) ? genre : 'All genres'
  const list = filterTitles(items, active, hideWatched)
  list.sort((a, b) =>
    order === 'A–Z'
      ? a.title.localeCompare(b.title)
      : order === 'Release year'
        ? (b.year || 0) - (a.year || 0)
        : b.added - a.added,
  )
  return (
    <>
      <div className="tools">
        <Dropdown
          label="Sort by"
          value={order}
          options={['Recently added', 'A–Z', 'Release year']}
          icon={<ArrowDownAZ />}
          openOnArrow={false}
          onChange={sort}
        />
        {genres.length > 0 && (
          <Dropdown
            label="Genre"
            value={active}
            options={['All genres', ...genres]}
            icon={<SlidersHorizontal />}
            openOnArrow={false}
            onChange={filter}
          />
        )}
        {movies && <HideWatched checked={hideWatched} onChange={setHideWatched} />}
      </div>
      {!list.length && <p>No unwatched movies</p>}
      <Gallery items={list} client={client} select={select} restore={restore} />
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
              {season == null ? 'Episodes' : season ? 'Season ' + season : 'Specials'}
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
                    {m.episode_title && m.episode != null ? m.episode + '. ' : ''}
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
        {isSeriesItem(m) && <p>{[m.title, episode(m)].filter(Boolean).join(' · ')}</p>}
        <h1>{isSeriesItem(m) ? episodeName(m) : m.title}</h1>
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
