import { Check } from 'lucide-react'
import { art, duration, type Media } from './api'
import { episodeName, type Series, titleLink } from './catalog'
import { WatchProgress } from './watch-progress'
import './series.css'

function EpisodeCard({ m }: { m: Media }) {
  return (
    <a className="episode-card" href={titleLink(m)}>
      <div className="episode-thumbnail">
        {m.art && <img alt="" loading="lazy" src={art(m)} onError={(e) => (e.currentTarget.hidden = true)} />}
        {m.watched && <Check className="episode-check" role="img" aria-label="Watched" strokeWidth={3} />}
        <WatchProgress media={m} />
      </div>
      <strong>
        {m.episode_title && m.episode != null ? m.episode + '. ' : ''}
        {episodeName(m)}
      </strong>
      <small>{duration(m.duration)}</small>
    </a>
  )
}

export function SeriesView({ series }: { series: Series }) {
  const seasons = new Map<number | null, Media[]>()
  for (const episode of series.episodes) {
    const season = episode.season
    if (!seasons.has(season)) seasons.set(season, [])
    seasons.get(season)!.push(episode)
  }
  return (
    <main className="view-body series-view">
      <div className="view-head">
        <h1>{series.title}</h1>
      </div>
      {[...seasons].map(([season, episodes]) => (
        <section key={season}>
          <h2>
            {season == null ? 'Episodes' : season ? 'Season ' + season : 'Specials'}
            <small>
              {episodes.filter((e) => e.watched).length} of {episodes.length} watched
            </small>
          </h2>
          <div className="episode-grid">
            {episodes.map((m) => (
              <EpisodeCard m={m} key={m.id} />
            ))}
          </div>
        </section>
      ))}
    </main>
  )
}
