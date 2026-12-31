import type { LibraryEntry } from './library-history'
import { ArtworkImage } from './artwork'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { duration, type Media } from './api'
import { episodeName, type Series, titleLink } from './catalog'
import { useWatchMenu, type ChangeProgress } from './watch-menu'
import { WatchProgress } from './watch-progress'
import './series.css'

type Actions = Pick<ReturnType<typeof useWatchMenu>, 'bind' | 'more'>

function EpisodeCard({ m, bind, more }: { m: Media } & Actions) {
  return (
    <article className="episode-entry" data-prepare={m.id}>
      <a className="episode-card" href={titleLink(m)} {...bind(m)}>
        <div className="episode-thumbnail">
          <ArtworkImage lazy imageKey={m.cover} size="tile" />
          {m.watched && <Check className="episode-check" role="img" aria-label="Watched" strokeWidth={3} />}
          <WatchProgress media={m} />
        </div>
        <strong>
          {m.episode_title && m.episode != null ? m.episode + '. ' : ''}
          {episodeName(m)}
        </strong>
        <small>{duration(m.duration)}</small>
      </a>
      {more(m)}
    </article>
  )
}

function Season({
  seasonsState,
  title,
  episodes,
  mobile,
  bind,
  more,
}: {
  seasonsState: LibraryEntry['seasons']
  title: string
  episodes: Media[]
  mobile: boolean
} & Actions) {
  const watched = episodes.filter((e) => e.watched).length
  const complete = watched === episodes.length
  const saved = seasonsState.get(title)
  const [folded, fold] = useState(saved?.complete === complete ? saved.folded : complete)
  const wasComplete = useRef(complete)
  const collapsed = mobile && folded
  const grid = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  // Preserve a manual expansion across library polls until completion actually changes.
  useLayoutEffect(() => {
    if (wasComplete.current === complete) return
    wasComplete.current = complete
    seasonsState.delete(title)
    if (complete && document.getElementById(grid)?.contains(document.activeElement))
      toggle.current?.focus({ preventScroll: true })
    fold(complete)
  }, [complete, grid, seasonsState, title])
  const group = { title, episodes }
  const heading = (
    <>
      {title}
      <small>
        {watched} of {episodes.length} watched
      </small>
    </>
  )
  return (
    <section>
      <div className="season-header">
        <h2>
          {mobile ? (
            <button
              type="button"
              ref={toggle}
              aria-controls={grid}
              aria-expanded={!collapsed}
              {...bind(group)}
              onClick={() => {
                seasonsState.set(title, { complete, folded: !folded })
                fold(!folded)
              }}
            >
              <ChevronDown size={18} />
              {heading}
            </button>
          ) : (
            <span {...bind(group)}>{heading}</span>
          )}
        </h2>
        {more(group)}
      </div>
      <div className="episode-grid" id={grid} hidden={collapsed}>
        {!collapsed && episodes.map((m) => <EpisodeCard m={m} key={m.id} bind={bind} more={more} />)}
      </div>
    </section>
  )
}

export function SeriesView({
  series,
  change,
  seasonsState,
}: {
  series: Series
  change: ChangeProgress
  seasonsState: LibraryEntry['seasons']
}) {
  const { bind, more, menu } = useWatchMenu(change)
  const [viewport] = useState(() => matchMedia('(max-width: 720px)'))
  const [mobile, setMobile] = useState(viewport.matches)
  useEffect(() => {
    const resize = () => setMobile(viewport.matches)
    viewport.addEventListener('change', resize)
    return () => viewport.removeEventListener('change', resize)
  }, [viewport])
  const seasons = new Map<number | null, Media[]>()
  for (const episode of series.episodes) {
    const season = episode.season
    if (!seasons.has(season)) seasons.set(season, [])
    seasons.get(season)!.push(episode)
  }
  return (
    <main className="view-body series-view">
      <div className="view-head">
        <h1 {...bind(series)}>{series.title}</h1>
        {more(series)}
      </div>
      {[...seasons].map(([season, episodes]) => (
        <Season
          seasonsState={seasonsState}
          key={season ?? 'unknown'}
          title={season == null ? 'Episodes' : season ? 'Season ' + season : 'Specials'}
          episodes={episodes}
          mobile={mobile}
          bind={bind}
          more={more}
        />
      ))}
      {menu}
    </main>
  )
}
