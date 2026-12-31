import { Metadata } from '../shared/metadata'
import type { LibraryEntry } from './library-history'
import { ArtworkImage } from './artwork'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { episode, type Media } from './api'
import { cover, titleLink, titles, type Title } from './catalog'
import { useModalDialog } from './dialog'
import { useWatchMenu, type ChangeProgress } from './watch-menu'

export function LibrarySearch({
  view,
  items,
  close,
  change,
}: {
  view: LibraryEntry
  items: Media[]
  close: () => void
  change: ChangeProgress
}) {
  const { bind, menu } = useWatchMenu(change)
  const popup = useModalDialog()
  const list = useRef<HTMLDivElement>(null)
  const [query, search] = useState(view.search?.query ?? '')
  const [selected, select] = useState(view.search?.selected)
  const restored = useRef(view.search)
  const remember = (id: string) => {
    view.search = { query, selected: id, offset: list.current?.scrollTop ?? 0 }
  }
  const term = query.trim().toLowerCase()
  const results = useMemo((): Title[] => {
    if (!term) return []
    const shows = titles(items).filter((m) => m.title.toLowerCase().includes(term))
    const episodes = items.filter((m) => m.episode_title?.toLowerCase().includes(term))
    return [...shows, ...episodes].slice(0, 14)
  }, [items, term])
  const index = results.findIndex((m) => m.id === selected)
  const active = results[index]
  const activeId = active && 'result-' + active.id
  useLayoutEffect(() => {
    if (restored.current && list.current) {
      list.current.scrollTop = restored.current.offset
      restored.current = undefined
      return
    }
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
    else list.current?.scrollTo(0, 0)
  }, [activeId, term])
  return (
    <dialog
      ref={popup}
      className="search-popup"
      aria-label="Search"
      onCancel={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="search-field">
        <Search />
        <input
          autoFocus
          role="combobox"
          aria-label="Search your library"
          aria-autocomplete="list"
          aria-expanded={results.length > 0}
          aria-controls="search-results"
          aria-activedescendant={activeId}
          placeholder="Search your library"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            select(undefined)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !results.length) return
            if (active && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
              bind(active).onKeyDown?.(e)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              remember((active ?? results[0]).id)
              location.hash = titleLink(active ?? results[0])
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const next =
                e.key === 'ArrowDown'
                  ? (index + 1) % results.length
                  : index <= 0
                    ? results.length - 1
                    : index - 1
              select(results[next].id)
            }
          }}
        />
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
      <div ref={list} id="search-results" className="search-results" role="listbox" aria-label="Titles">
        {results.map((m) => (
          <a
            key={m.id}
            {...bind(m)}
            id={'result-' + m.id}
            role="option"
            aria-selected={active === m}
            tabIndex={-1}
            onClick={() => remember(m.id)}
            href={titleLink(m)}
          >
            <ArtworkImage imageKey={cover(m)} size={480} />
            <Metadata
              parts={'episodes' in m ? [m.title, 'Series'] : [m.title, episode(m), m.episode_title]}
            />
          </a>
        ))}
      </div>
      {menu}
    </dialog>
  )
}
