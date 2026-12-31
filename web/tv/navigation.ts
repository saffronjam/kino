import type { Key } from './platforms/platform'

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
// Project the edge of the focused tile in the direction of travel. Prefer
// overlapping neighbors so a tall mosaic tile can reach both smaller tiles.
export function distance(a: Box, b: Box, key: Key) {
  const vertical = key === 'up' || key === 'down'
  const d =
    key === 'down'
      ? b.top - a.bottom
      : key === 'up'
        ? a.top - b.bottom
        : key === 'left'
          ? a.left - b.right
          : b.left - a.right
  if (d < -1) return Infinity
  const [x, x2, y, y2] = vertical ? [a.left, a.right, b.left, b.right] : [a.top, a.bottom, b.top, b.bottom]
  const gap = Math.max(0, y - x2, x - y2)
  return d + Math.abs(x + x2 - y - y2) * 0.12 + (gap ? gap * 3 + 1000 : 0)
}
export const focusable = 'button:not(:disabled), input:not(:disabled), [data-remote]'
// Mosaic tiles have different spans. Cache their layout coordinates, which
// don't change while the focus scale or the scroll animation is running.
const layouts = new WeakMap<HTMLElement, { boxes?: Map<HTMLElement, Box> }>()
function libraryLayout(sheet: HTMLElement) {
  let layout = layouts.get(sheet)
  if (!layout) {
    const cache: { boxes?: Map<HTMLElement, Box> } = {}
    const reset = () => {
      cache.boxes = undefined
    }
    new MutationObserver(reset).observe(sheet, {
      subtree: true,
      childList: true,
      attributeFilter: ['inert', 'disabled'],
    })
    new ResizeObserver(reset).observe(sheet)
    layouts.set(sheet, cache)
    layout = cache
  }
  if (!layout.boxes) {
    layout.boxes = new Map()
    for (const node of sheet.querySelectorAll<HTMLElement>(focusable)) {
      if (node.closest('[inert]') || !node.offsetWidth) continue
      let left = 0,
        top = 0
      for (let p: HTMLElement | null = node; p && p !== sheet; p = p.offsetParent as HTMLElement | null) {
        left += p.offsetLeft
        top += p.offsetTop
      }
      layout.boxes.set(node, { left, top, right: left + node.offsetWidth, bottom: top + node.offsetHeight })
    }
  }
  return layout.boxes
}

export function move(key: Key, root: HTMLElement) {
  const el = document.activeElement
  if (el instanceof HTMLButtonElement && el.parentElement?.matches('.episodes')) {
    const neighbor = episodeNeighbor(el, key)
    if (neighbor instanceof HTMLButtonElement) {
      if (key === 'up' || key === 'down') followEpisode(root, neighbor)
      neighbor.focus({ preventScroll: true })
      return
    }
  }
  const sheet = root.querySelector<HTMLElement>('.library-sheet')
  const boxes = sheet && libraryLayout(sheet)
  const all = boxes
    ? Array.from(boxes.keys())
    : Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter(
        (node) => !node.closest('[inert]') && node.getClientRects().length,
      )
  if (!(el instanceof HTMLElement) || !all.includes(el)) {
    all[0]?.focus()
    return
  }
  if (key === 'select') {
    if (el instanceof HTMLInputElement) {
      el.blur()
      all[all.indexOf(el) + 1]?.focus()
    } else el.click()
    return
  }
  if (!['left', 'right', 'up', 'down'].includes(key)) return
  const box = boxes?.get(el) ?? el.getBoundingClientRect()
  const upFromTile = key === 'up' && el.matches('.tile')
  let best: HTMLElement | undefined,
    score = Infinity
  for (const candidate of all) {
    if (el === candidate) continue
    const rect = boxes?.get(candidate) ?? candidate.getBoundingClientRect()
    if (
      upFromTile &&
      (rect.left >= box.right || rect.right <= box.left) &&
      candidate.closest('.browse-tools')
    )
      continue
    const cost = distance(box, rect, key)
    if (cost < score) {
      score = cost
      best = candidate
    }
  }
  if (best) {
    const episodes = root.matches('.episode-surface')
    if (episodes) followEpisode(root, best)
    if (sheet && boxes) {
      const rect = boxes.get(best)!
      const center = sheet.offsetTop + (rect.top + rect.bottom) / 2
      const top = best.matches('.tile') ? center - root.clientHeight / 2 : 0
      if (
        key === 'up' ||
        key === 'down' ||
        rect.top + sheet.offsetTop < root.scrollTop ||
        rect.bottom + sheet.offsetTop > root.scrollTop + root.clientHeight
      )
        slide(root, sheet, top)
    }
    best.focus({ preventScroll: true })
    if (!episodes && !sheet) best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
}

// Most episode moves have a direct neighbor. Only measure every tile at
// irregular edges like a season menu or a partially filled row.
function episodeNeighbor(button: HTMLButtonElement, key: Key) {
  if (key === 'left') return button.previousElementSibling
  if (key === 'right') return button.nextElementSibling
  if (key !== 'down' && key !== 'up') return
  const row = button.parentElement!
  const next = key === 'down' ? row.nextElementSibling : row.previousElementSibling
  if (next?.matches('.episodes')) return next.children[Array.from(row.children).indexOf(button)]
}

// Native smooth scrolling restarts on each repeat, letting focus outrun
// the virtual window. Move the window immediately and let the
// compositor slide the content from its current on-screen position.
function followEpisode(root: HTMLElement, target: HTMLElement) {
  const sheet = root.querySelector<HTMLElement>('.episode-sheet')!
  const previous = sheet.getBoundingClientRect().top
  const box = target.getBoundingClientRect()
  const half = root.clientHeight / 2
  const center = sheet.offsetTop + box.top - previous + box.height / 2
  slide(root, sheet, center - half, previous)
}

function slide(
  root: HTMLElement,
  sheet: HTMLElement,
  top: number,
  previous = sheet.getBoundingClientRect().top,
) {
  const half = root.clientHeight / 2
  for (const motion of sheet.getAnimations()) motion.cancel()
  root.scrollTop = top
  // If multiple repeats arrived during one stalled frame, never replay
  // a backlog of offscreen rows before revealing the new selection.
  const delta = previous - sheet.getBoundingClientRect().top
  const shift = Math.max(-half, Math.min(half, delta))
  if (Math.abs(shift) < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  sheet.animate([{ transform: 'translateY(' + shift + 'px)' }, { transform: 'translateY(0px)' }], {
    duration: 165,
    easing: 'cubic-bezier(.18,.56,.32,1)',
  })
}
