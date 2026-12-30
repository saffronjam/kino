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
export function move(key: Key, root: HTMLElement) {
  const el = document.activeElement
  const all = Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter(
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
  const box = el.getBoundingClientRect()
  const upFromTile = key === 'up' && el.matches('.tile')
  let best: HTMLElement | undefined,
    score = Infinity
  for (const candidate of all) {
    if (el === candidate) continue
    const rect = candidate.getBoundingClientRect()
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
    best.focus({ preventScroll: true })
    best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
}
