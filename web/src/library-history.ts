import { startTransition, useCallback, useLayoutEffect, useRef, useState } from 'react'

export type Filters = { genre: string; order: string; hideWatched: boolean }
export type SearchState = { query: string; selected?: string; offset: number }
export type LibraryEntry = {
  route: string
  offset: number
  filters?: Filters
  search?: SearchState
  expandedSessions: Set<string>
  seasons: Map<string, { complete: boolean; folded: boolean }>
  tile?: { href: string; index: number }
  libraryOrigin?: string
  playbackOrigin?: 'activity' | 'history'
}

const routeName = () => location.hash.slice(1) || 'home'
const entry = (route: string): LibraryEntry => ({
  route,
  offset: 0,
  seasons: new Map(),
  expandedSessions: new Set(),
})
const cards = '.mosaic-photo, .episode-card, .view-play, .view-title'

// Only an opaque ID goes in browser history. The search, filters and folded
// seasons belong to this viewer and last only until reload or sign-out.
export function useLibraryHistory(user?: string) {
  const [view, setView] = useState(() => entry(routeName()))
  const active = useRef(view)
  const entered = useRef<() => void>(undefined)
  const tabs = useRef(new Map<string, Filters>())
  const visits = useRef(new Map<number, LibraryEntry>())
  const [searchOpen, showSearch] = useState(false)
  const nextId = useRef(0)
  const register = useCallback((next: LibraryEntry) => {
    const id = ++nextId.current
    history.replaceState({ ...history.state, kinoVisit: id }, '')
    visits.current.set(id, next)
  }, [])
  const navigate = useCallback(
    (route: string) => {
      const old = active.current
      old.offset = window.scrollY
      const focused = document.activeElement
      if (focused instanceof HTMLAnchorElement && focused.matches(cards)) {
        old.tile = {
          href: focused.hash,
          index: Array.from(document.querySelectorAll(cards)).indexOf(focused),
        }
      }
      let next = visits.current.get(history.state?.kinoVisit)
      if (!next || next.route !== route) {
        next = entry(route)
        next.filters = tabs.current.get(route)
        if (/^(home|movies|series|title)(\/|$)/.test(old.route)) next.libraryOrigin = old.route
        if (route.startsWith('admin/history/')) {
          if (old.route === 'admin/history') next.playbackOrigin = 'history'
          if (old.route === 'admin/activity' || old.route === 'admin') next.playbackOrigin = 'activity'
        }
        register(next)
      }
      const target = next
      active.current = target
      const show = () =>
        startTransition(() => {
          showSearch(!!target.search)
          setView(target)
        })
      // Capture the library until React commits the incoming player, even
      // when the player bundle is still loading on the first visit.
      entered.current?.()
      if (
        route.startsWith('play/') &&
        !old.route.startsWith('play/') &&
        document.startViewTransition &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        document.startViewTransition(
          () =>
            new Promise<void>((resolve) => {
              if (active.current !== target) return resolve()
              entered.current = resolve
              show()
            }),
        )
      } else show()
    },
    [register],
  )
  useLayoutEffect(() => {
    const restoration = history.scrollRestoration
    history.scrollRestoration = 'manual'
    const initial = entry(routeName())
    active.current = initial
    setView(initial)
    showSearch(false)
    visits.current.clear()
    tabs.current.clear()
    register(initial)
    return () => {
      entered.current?.()
      history.scrollRestoration = restoration
    }
  }, [user, register])
  useLayoutEffect(() => {
    if (view === active.current) {
      entered.current?.()
      entered.current = undefined
    }
    window.scrollTo(0, view.offset)
    if (!view.tile || view.search) return
    const tiles = document.querySelectorAll<HTMLAnchorElement>(cards)
    const { index, href } = view.tile
    const target =
      tiles[index]?.hash === href
        ? tiles[index]
        : (Array.from(tiles).find((el) => el.hash === href) ?? tiles[Math.min(index, tiles.length - 1)])
    target?.focus({ preventScroll: true })
  }, [view])
  return {
    view,
    navigate,
    searchOpen,
    showSearch,
    saveFilters: (filters: Filters) => {
      view.filters = filters
      tabs.current.set(view.route, filters)
    },
  }
}
