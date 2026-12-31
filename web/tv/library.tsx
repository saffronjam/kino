import { Metadata, VideoSpecs, audioTracks, TrackSummary } from '../shared/metadata'
import { useResultsTransition } from '../shared/results'
import type { ReactNode } from 'react'
import { subtitleLabel } from '../src/media-labels'
import { actions, type OpenPopup } from './actions'
import { memo, useEffect, useMemo, useLayoutEffect, useRef, useState } from 'react'
import { Check, Play, RotateCcw, ArrowLeft, Ellipsis, SlidersHorizontal } from 'lucide-react'
import { duration, episode, isSeriesItem, type Media } from '../src/api'
import {
  cover,
  episodeName,
  filterTitles,
  artwork,
  tileSource,
  type Title,
  type Series,
} from '../src/catalog'
import { HeroMetadata } from '../shared/hero-metadata'
import { HideWatched } from '../shared/hide-watched'
import { Dropdown } from '../src/dropdown'
import { WatchProgress } from '../src/watch-progress'
import type { TVClient } from './client'

// Share one observer per scroll surface. Load the next row before the viewer
// reaches it, without keeping the whole library decoded.
type Visibility = (visible: boolean, near: boolean, box: DOMRectReadOnly) => void
const visibility = new WeakMap<Element, Visibility>()
const observers = new WeakMap<Element, IntersectionObserver>()
function observe(el: Element, notify: Visibility) {
  const root = el.closest('.tab-stack > div') || document.documentElement
  let observer = observers.get(root)
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const box = entry.boundingClientRect
          visibility.get(entry.target)?.(entry.isIntersecting, box.top >= innerHeight || box.bottom <= 0, box)
        }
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

// A slow disk read can leave several rows waiting. Rank them at dispatch
// time so the next slot follows focus, even if the viewer reversed direction.
function episodePriority(image: HTMLImageElement) {
  const focus = document.activeElement
  const row = focus?.closest('.episodes')
  if (row?.contains(image)) return focus?.contains(image) ? 4 : 3
  if (row?.previousElementSibling?.contains(image) || row?.nextElementSibling?.contains(image)) return 2
  return 1
}

export function Photo({
  item,
  client,
  eager = false,
  size = 'full',
}: {
  item: Title
  client: TVClient
  eager?: boolean
  size?: 'full' | 'small' | 'mosaic' | 'episode'
}) {
  const ref = useRef<HTMLImageElement>(null)
  const active = useRef('')
  const mosaic = size === 'mosaic'
  const key = cover(item)
  const path = key && artwork(key, size === 'small' || size === 'episode' ? 480 : 'original')
  useLayoutEffect(() => {
    const image = ref.current
    if (!image || !key || !path) return
    let release: (() => void) | undefined
    let rank = 1
    const tile = image.closest('.tile')
    let releaseTimer = 0
    function retire() {
      tile?.removeAttribute('data-near')
      image?.removeAttribute('src')
      release?.()
      release = undefined
    }
    const update = (visible: boolean, near: boolean, box?: DOMRectReadOnly) => {
      if (visible) {
        clearTimeout(releaseTimer)
        tile?.setAttribute('data-near', '')
        rank = near ? 1 : 2
        if (release) return
        active.current = mosaic && box ? tileSource(key, box.width, box.height) : path
        release = client.artwork.acquire(
          active.current,
          (src) => {
            image.src = src
          },
          () => {
            if (!image.closest('[inert]')) return size === 'episode' ? episodePriority(image) : rank
            if (!eager || !image.closest('.tab-stack[data-warm]')) return 0
            // Give the first screen of each library tab the same priority
            // as overscan. The alternate watched grid can trickle in later.
            return rank === 2 && image.closest('.result-sets > div:not([inert])') ? 1 : 0.5
          },
        )
      } else if (release) {
        // Keep recently decoded pixels through a quick direction reversal.
        // Leave pending requests free to cancel as soon as the tile departs.
        if (tile && image.hasAttribute('src')) releaseTimer = window.setTimeout(retire, 1200)
        else retire()
      }
    }
    // Episode rows already have a bounded window. Keep their images ready
    // until the row leaves it, including when we reverse direction.
    if (size === 'episode') {
      update(true, true)
      return () => release?.()
    }
    if (!mosaic && eager && client.artwork.has(path)) update(true, false)
    const stop = observe(image, update)
    return () => {
      stop()
      clearTimeout(releaseTimer)
      retire()
    }
  }, [client, key, path, eager, mosaic, size])
  if (!path) return null
  return (
    <img
      alt=""
      decoding="async"
      ref={ref}
      onError={(e) => {
        const img = e.currentTarget
        if (img.src) client.brokenCover(active.current, img.src)
        img.removeAttribute('src')
      }}
    />
  )
}

type GridProps = { client: TVClient; items: Title[]; select: (m: Title) => void; open: OpenPopup }
const batch = 24
export function Gallery({
  client,
  items,
  select,
  open,
  title,
  watching = false,
  grid = false,
}: GridProps & { title?: string; watching?: boolean; grid?: boolean }) {
  const prefix = title || 'browse'
  // On the 1080p canvas this covers the first screen and the next row.
  const firstScreen = grid ? 16 : 9
  // Two mosaic groups cover the TV and its overscan. Add larger batches
  // only when the viewer gets close to the end of those rows.
  const [limit, extend] = useState(grid ? batch : 12)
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
      <div className={'tiles' + (grid ? '' : ' mosaic') + (watching ? ' watching' : '')}>
        {items.slice(0, limit).map((m, i) => {
          const series = 'episodes' in m
          const watched = !watching && (series ? m.episodes.every((e) => e.watched) : m.watched)
          const info = series ? (
            m.episodes.length + (m.episodes.length === 1 ? ' episode' : ' episodes')
          ) : (
            <Metadata
              parts={[
                episode(m) || m.year,
                watching ? duration(m.duration - m.position) + ' left' : duration(m.duration),
              ]}
            />
          )
          const tile = (
            <button
              key={m.id}
              ref={i === limit - 1 ? edge : undefined}
              data-id={prefix + m.id}
              data-prepare={series ? undefined : m.id}
              data-watch=""
              data-watched={watched}
              onContextMenu={actions(open, m, watching)}
              className="tile"
              onClick={() => select(m)}
            >
              <Photo item={m} client={client} eager={i < firstScreen} size={grid ? 'small' : 'mosaic'} />
              <div>
                <strong>{m.title}</strong>
                <small>{info}</small>
              </div>
              {watched && (
                <span className="check" role="img" aria-label="Watched">
                  <Check strokeWidth={3} />
                </span>
              )}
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

export function Browse({ items, client, select, open, movies }: GridProps & { movies?: boolean }) {
  const [order, sort] = useState('Recently added')
  const [genre, filter] = useState('All genres')
  const [hideWatched, setHideWatched] = useState(false)
  const results = useResultsTransition(genre, order)
  const genres = useMemo(() => Array.from(new Set(items.flatMap((m) => m.genres || []))).sort(), [items])
  const active = genres.includes(genre) ? genre : 'All genres'
  // Changing the size of every cover at once can stall Tizen's renderer.
  // Keep the two movie layouts ready and crossfade their existing layers.
  const layouts = useMemo(() => {
    const list = filterTitles(items, active, false)
    list.sort((a, b) =>
      order === 'A–Z'
        ? a.title.localeCompare(b.title)
        : order === 'Release year'
          ? (b.year || 0) - (a.year || 0)
          : b.added - a.added,
    )
    const gallery = (titles: Title[]) => (
      <Gallery items={titles} client={client} select={select} open={open} />
    )
    const unseen = movies ? filterTitles(list, 'All genres', true) : list
    return {
      all: gallery(list),
      unseen:
        unseen.length === list.length ? null : unseen.length ? gallery(unseen) : <p>No unwatched movies</p>,
    }
  }, [items, active, order, movies, client, select, open])
  // Prioritize painting the selected sort/genre. The other layout can
  // catch up after the transition, or immediately if the viewer toggles.
  const [standby, prepare] = useState(layouts)
  useEffect(() => {
    if (!movies || layouts === standby) return
    const id = setTimeout(() => prepare(layouts), 450)
    return () => clearTimeout(id)
  }, [layouts, standby, movies])
  const hiding = hideWatched && !!layouts.unseen
  useLayoutEffect(() => client.artwork.schedule(), [client, hiding])
  if (!items.length) return <p>No titles here yet.</p>
  return (
    <>
      <div className="tools browse-tools">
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
        <Dropdown
          label="Sort by"
          value={order}
          options={['Recently added', 'A–Z', 'Release year']}
          openOnArrow={false}
          onChange={sort}
        />
        {movies && <HideWatched checked={hideWatched} onChange={setHideWatched} />}
      </div>
      <div className="result-sets" ref={results}>
        <div inert={hiding} aria-hidden={hiding}>
          {hiding ? standby.all : layouts.all}
        </div>
        {layouts.unseen && (
          <div inert={!hiding} aria-hidden={!hiding}>
            {hiding ? layouts.unseen : standby.unseen}
          </div>
        )}
      </div>
    </>
  )
}

// The TV renders on a fixed 1920px canvas. Reserve the complete scroll
// height, but only lay out the rows around the viewport and remote focus.
const rowHeight = 382
function episodeRows(show: Series) {
  const groups = new Map<number | null, Media[]>()
  for (const m of show.episodes) {
    const group = groups.get(m.season)
    if (group) group.push(m)
    else groups.set(m.season, [m])
  }
  let top = 0
  const rows = []
  for (const [season, episodes] of groups) {
    const title = season == null ? 'Episodes' : season ? 'Season ' + season : 'Specials'
    rows.push({ top, title, episodes, watched: episodes.filter((m) => m.watched).length })
    top += 88
    for (let i = 0; i < episodes.length; i += 4) {
      rows.push({ top, episodes: episodes.slice(i, i + 4) })
      top += rowHeight
    }
    top += 28
  }
  return { rows, height: top }
}

type EpisodeProps = {
  client: TVClient
  select: (m: Media) => void
  open: OpenPopup
}

const EpisodeRow = memo(function EpisodeRow({
  row,
  client,
  select,
  open,
}: EpisodeProps & {
  row: ReturnType<typeof episodeRows>['rows'][number]
}) {
  const { top, episodes } = row
  if (row.title)
    return (
      <h2 style={{ top }}>
        {row.title}
        <small>
          {row.watched} of {episodes.length} watched
        </small>
        <button
          className="more-actions"
          aria-label={row.title + ' actions'}
          aria-haspopup="menu"
          onClick={actions(open, { title: row.title, episodes })}
        >
          <Ellipsis />
        </button>
      </h2>
    )
  return (
    <div className="tiles episodes" style={{ top }}>
      {episodes.map((m) => (
        <button
          key={m.id}
          data-id={m.id}
          data-prepare={m.id}
          data-watch=""
          onContextMenu={actions(open, m)}
          onClick={() => select(m)}
        >
          <div className="still" data-watched={m.watched}>
            <Photo client={client} item={m} size="episode" />
            {m.watched && (
              <span className="check" role="img" aria-label="Watched">
                <Check strokeWidth={3} />
              </span>
            )}
            <WatchProgress media={m} />
          </div>
          <strong>
            {m.episode_title && m.episode != null ? m.episode + '. ' : ''}
            {episodeName(m)}
          </strong>
          <small>{duration(m.duration)}</small>
        </button>
      ))}
    </div>
  )
})

export const Episodes = memo(function Episodes({
  show,
  client,
  select,
  back,
  open,
}: EpisodeProps & {
  show: Series
  back: () => void
}) {
  const { rows, height } = useMemo(() => episodeRows(show), [show])
  const viewport = innerHeight
  const [offset, setOffset] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const pane = ref.current!.closest('.episode-surface')!
    const onScroll = () => setOffset(Math.floor(pane.scrollTop / rowHeight) * rowHeight)
    pane.addEventListener('scroll', onScroll)
    return () => pane.removeEventListener('scroll', onScroll)
  }, [])
  return (
    <div className="episode-sheet">
      <button className="back" onClick={back}>
        <ArrowLeft /> Series
      </button>
      <h1>{show.title}</h1>
      <div className="episode-rows" ref={ref} style={{ height }}>
        {rows.map((row) => {
          if (row.top < offset - rowHeight * 3 || row.top > offset + viewport + rowHeight * 3) return null
          return (
            <EpisodeRow
              key={row.title ?? row.episodes[0].id}
              row={row}
              client={client}
              select={select}
              open={open}
            />
          )
        })}
      </div>
    </div>
  )
})

function Tracks({ label, values, open }: { label: string; values: ReactNode[]; open: OpenPopup }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <span>
          <TrackSummary values={values} limit={2} />
        </span>
        {values.length > 2 && (
          <button aria-haspopup="dialog" onClick={(e) => open({ label, values, anchor: e.currentTarget })}>
            and {values.length - 2} more…
          </button>
        )}
      </dd>
    </div>
  )
}

export function Details({
  media: m,
  client,
  play,
  back,
  open,
}: {
  media: Media
  client: TVClient
  play: (start: number) => void
  back: () => void
  open: OpenPopup
}) {
  return (
    <article className="details">
      <Photo client={client} item={m} eager />
      <button className="back" onClick={back}>
        <ArrowLeft /> Back
      </button>
      <div>
        {isSeriesItem(m) && <p>{m.title}</p>}
        <h1>{isSeriesItem(m) ? episodeName(m) : m.title}</h1>
        <HeroMetadata media={m} tv />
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
          <button
            className="more-actions"
            aria-label={m.title + ' actions'}
            aria-haspopup="menu"
            onClick={actions(open, m, m.position > 0 && !m.dismissed)}
          >
            <Ellipsis />
          </button>
        </div>
        {m.position > 0 && <small>{duration(m.duration - m.position)} left</small>}
      </div>
      <footer>
        <dl>
          <div>
            <dt>Video</dt>
            <dd>
              <VideoSpecs media={m} />
            </dd>
          </div>
          <div>
            <dt>Bitrate</dt>
            <dd>{(m.bitrate / 1e6).toFixed(1)} Mbps</dd>
          </div>
        </dl>
        <dl>
          <Tracks open={open} label="Audio" values={audioTracks(m.audio)} />
          <Tracks open={open} label="Subtitles" values={m.subtitles.map(subtitleLabel)} />
        </dl>
      </footer>
    </article>
  )
}
