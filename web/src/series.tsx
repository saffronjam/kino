import { Circle, CircleCheck, CirclePlay } from 'lucide-react'
import { art, duration, type Media } from './api'
import { episodeName, type Series, titleLink } from './catalog'
import './series.css'

function EpisodeCard({ m }: { m: Media }) {
  const Status = m.watched ? CircleCheck : m.position ? CirclePlay : Circle
  const state = m.watched ? 'Watched' : m.position ? 'In progress' : 'Unwatched'
  return (
    <a className="episode-card" href={titleLink(m)}>
      <div>
        {m.art && <img alt="" loading="lazy" src={art(m)} onError={(e) => (e.currentTarget.hidden = true)} />}
      </div>
      <strong>
        {m.episode_title ? m.episode + '. ' : ''}
        {episodeName(m)}
      </strong>
      <small>
        {duration(m.duration)}
        <span className={m.watched ? 'watched' : ''}>
          <Status size={15} />
          {state}
        </span>
      </small>
    </a>
  )
}

export function SeriesView({ series }: { series: Series }) {
  const seasons = new Map<number, Media[]>()
  for (const episode of series.episodes) {
    const season = episode.season ?? 0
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
            {season ? 'Season ' + season : 'Specials'}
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
