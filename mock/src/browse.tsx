import { useState } from 'react'
import { ArrowDownWideNarrow, ChevronDown, Play, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { library, findTitle, art, recent, duration, hasLogo, quality, type Title } from './catalog'
import { useSimulation } from './simulation'
import { Dropdown } from './dropdown'
import type { Viewer } from './main'

function TitleHeader({ title, viewer, restart }: { title: Title; viewer: Viewer; restart: () => void }) {
  const { scene, reset } = useSimulation()
  const progress = viewer.progress[title.id] || 0
  return (
    <section className={'hero ' + title.id} aria-label={title.name}>
      <div key={title.id} className="backdrop">
        {scene !== 'noArt' && (
          <img
            src={title.id === 'dune' ? art(title, 'scene') : art(title, 'wide')}
            alt=""
            fetchPriority="high"
          />
        )}
      </div>
      <div key={'info-' + title.id} className="feature">
        <h1 className={scene !== 'noArt' && hasLogo(title) ? 'logo-title' : ''}>
          {scene !== 'noArt' && hasLogo(title) ? (
            <img src={art(title, 'logo')} alt={title.name} />
          ) : (
            title.name
          )}
        </h1>
        <div className="meta">
          <span>{title.year}</span>
          <b />
          {title.episode ? 'Series' : duration(title.minutes)}
          <b />
          {title.genres.replace(', ', ' • ')}
          <span className="tags">
            <span>{title.hd ? 'HD' : '4K'}</span>
            {!title.hd && <span>HDR</span>}
          </span>
        </div>
        {title.episode && <h3>{title.episode}</h3>}
        <p>{title.synopsis}</p>
        {scene === 'unavailable' ? (
          <div className="file-unavailable" role="alert">
            <strong>File unavailable</strong>
            <small>Kino can’t find this file in your media folders.</small>
            <button className="button glass" onClick={reset}>
              Check again
            </button>
          </div>
        ) : (
          <div className="actions">
            <a className="button primary" href={'#play/' + title.id}>
              <Play fill="currentColor" size={19} />
              {progress ? 'Resume' : title.episode ? 'Play episode' : 'Play movie'}
            </a>
            {progress > 0 && (
              <button className="button glass" onClick={restart}>
                <RotateCcw size={19} />
                Restart
              </button>
            )}
          </div>
        )}
        {progress > 0 && (
          <div className="resume-progress">
            <ProgressBar pct={progress / (title.minutes * 60)} />
            {duration(Math.ceil(title.minutes - progress / 60))} left
          </div>
        )}
      </div>
    </section>
  )
}

export function ProgressBar({ pct }: { pct: number }) {
  return (
    <span className="progress">
      <span style={{ width: Math.min(1, pct) * 100 + '%' }} />
    </span>
  )
}

export function Details({
  title: t,
  viewer,
  restart,
}: {
  title: Title
  viewer: Viewer
  restart: () => void
}) {
  const lang =
    t.id === 'days' ? 'Japanese' : t.id === 'dark' ? 'German' : t.id === 'flow' ? 'Score' : 'English'
  return (
    <>
      <TitleHeader title={t} viewer={viewer} restart={restart} />
      <div className="details-body">
        <div className="movie-data">
          <dl>
            <div>
              <dt>{t.episode ? 'Created by' : 'Director'}</dt>
              <dd>{t.credits}</dd>
            </div>
            <div>
              <dt>Cast</dt>
              <dd>{t.cast}</dd>
            </div>
          </dl>
          <dl>
            <div>
              <dt>Video</dt>
              <dd>
                {quality(t)} · {t.hd ? 'H.264' : 'HEVC 10-bit'} · {duration(t.minutes)}
              </dd>
            </div>
            <div>
              <dt>Audio</dt>
              <dd>{lang} · Dolby Digital Plus 5.1</dd>
            </div>
            <div>
              <dt>Subtitles</dt>
              <dd>Swedish, English</dd>
            </div>
          </dl>
        </div>
        <details className="file-info">
          <summary>
            Media information
            <ChevronDown size={18} />
          </summary>
          <dl>
            <div>
              <dt>File</dt>
              <dd>
                {t.episode ? 'Series' : 'Movies'} / {t.name} ({t.year}) / {t.name}{' '}
                {t.episode?.split(' · ')[0] || '(' + t.year + ')'}.mkv
              </dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{t.hd ? '1920 × 1080 · 14.8 Mbps' : '3840 × 2160 · 62.4 Mbps'} · 23.976 fps</dd>
            </div>
            <div>
              <dt>Subtitles</dt>
              <dd>Swedish · OpenSubtitles, English · Embedded</dd>
            </div>
            <div>
              <dt>Artwork</dt>
              <dd>TMDB · Matched automatically</dd>
            </div>
          </dl>
        </details>
      </div>
    </>
  )
}

function Mosaic({ items, viewer, resume = false }: { items: Title[]; viewer: Viewer; resume?: boolean }) {
  return (
    <div className="mosaic-grid">
      {items.map((t) => {
        const time = viewer.progress[t.id] || 0
        const episode = t.episode?.split(' · ')[0]
        const info = time
          ? [episode, duration(Math.ceil(t.minutes - time / 60)) + ' left'].filter(Boolean).join(' · ')
          : t.episode || t.year + ' · ' + duration(t.minutes)
        return (
          <article key={t.id}>
            <a href={'#title/' + t.id} className="mosaic-photo">
              <img alt="" loading="lazy" src={art(t, resume ? 'still' : 'wide')} />
              <div>
                <strong>{t.name}</strong>
                <small>{info}</small>
              </div>
              {time > 0 && <ProgressBar pct={time / (t.minutes * 60)} />}
            </a>
            <a
              className="view-play"
              href={'#play/' + t.id}
              aria-label={(time ? 'Resume ' : 'Play ') + t.name}
            >
              <Play fill="currentColor" size={16} />
            </a>
          </article>
        )
      })}
    </div>
  )
}

export function Catalog({ page, viewer }: { page: string; viewer: Viewer }) {
  const [genre, filter] = useState('All genres')
  const [sort, order] = useState('Recently added')
  if (page === 'home') {
    const queue = Object.keys(viewer.progress)
      .map(findTitle)
      .filter((t) => t && viewer.progress[t.id] > 0)
    return (
      <div className="view-body">
        {queue.length > 0 && (
          <section>
            <h2>Continue watching</h2>
            <Mosaic items={queue} viewer={viewer} resume />
          </section>
        )}
        <section>
          <h2>Recently added</h2>
          <Mosaic items={recent} viewer={viewer} />
        </section>
      </div>
    )
  }
  const list = library.filter((t) => !!t.episode === (page === 'series'))
  const genres = [...new Set(list.flatMap((t) => t.genres.split(', ')))].sort()
  const items = list.filter((t) => genre === 'All genres' || t.genres.split(', ').includes(genre))
  if (sort === 'Title') items.sort((a, b) => a.name.localeCompare(b.name))
  if (sort === 'Release year') items.sort((a, b) => b.year - a.year)
  if (sort === 'Recently added') {
    const rank = (t: Title) => (recent.includes(t) ? recent.indexOf(t) : recent.length)
    items.sort((a, b) => rank(a) - rank(b))
  }
  return (
    <div className="view-body">
      <div className="view-head">
        <h1>
          {page === 'movies' ? 'Movies' : 'Series'} <small>{items.length}</small>
        </h1>
        <div className="filters">
          <Dropdown
            label="Genre"
            value={genre}
            options={['All genres', ...genres]}
            onChange={filter}
            icon={<SlidersHorizontal size={16} />}
          />
          <Dropdown
            label="Sort by"
            value={sort}
            options={['Recently added', 'Title', 'Release year']}
            onChange={order}
            icon={<ArrowDownWideNarrow size={16} />}
          />
        </div>
      </div>
      <Mosaic items={items} viewer={viewer} />
    </div>
  )
}
