import { Component, createRef, type ReactNode } from 'react'
import type { Media } from '../src/api'

type Props = { watching: Media[]; children: ReactNode }
const motion = { duration: 360, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' }

function measure(root: HTMLElement) {
  const elements = root.querySelectorAll<HTMLElement>(':scope > section, .resume-motion')
  return new Map(
    Array.from(elements, (el) => {
      const title = el.tagName === 'SECTION' ? null : el.querySelector('strong')
      return [el, { box: el.getBoundingClientRect(), title, size: title && getComputedStyle(title).fontSize }]
    }),
  )
}

type Snapshot = { before?: ReturnType<typeof measure>; focus: number } | null

// Measure only when the ordered list changes. Progress updates from another
// device can add or move cards, even when nothing has been dismissed.
export class HomeShelves extends Component<Props, unknown, Snapshot> {
  private root = createRef<HTMLDivElement>()
  private animations: Animation[] = []

  getSnapshotBeforeUpdate(previous: Props): Snapshot {
    const root = this.root.current!
    const { watching } = this.props
    if (
      root.closest('[inert]') ||
      (previous.watching.length === watching.length &&
        previous.watching.every((item, i) => item.id === watching[i].id))
    )
      return null
    const focus = Array.from(root.querySelectorAll('.resume-motion')).findIndex((el) =>
      el.contains(document.activeElement),
    )
    const before = matchMedia('(prefers-reduced-motion: reduce)').matches ? undefined : measure(root)
    const moved = focus < 0 ? -1 : watching.findIndex((item) => item.id === previous.watching[focus].id)
    return { before, focus: moved < 0 ? focus : moved }
  }

  componentDidUpdate(_props: Props, _state: unknown, snapshot: Snapshot) {
    if (!snapshot) return
    const { before, focus } = snapshot
    const root = this.root.current!
    if (focus !== -1 && document.activeElement === document.body) {
      const remaining = root.querySelectorAll<HTMLElement>(
        '.resume-motion .tile, .resume-motion .mosaic-photo',
      )
      const next =
        remaining[Math.min(focus, remaining.length - 1)] ||
        root.querySelector<HTMLElement>('.tile, .mosaic-photo')
      next?.focus({ preventScroll: true })
    }

    for (const animation of this.animations) animation.cancel()
    this.animations = []
    if (!before) return
    // Animate the absolute cover inside its new slot so the grid is laid out
    // once and the artwork can crop naturally without stretching the controls.
    for (const [el, { box, title, size }] of measure(root)) {
      const old = before.get(el)
      if (!old) {
        // The first card enters with its section. Animate later additions individually.
        if (title && !before.has(el.closest('section')!)) continue
        this.animations.push(
          el.animate(
            [
              { opacity: 0, transform: 'translateY(12px)' },
              { opacity: 1, transform: 'none' },
            ],
            motion,
          ),
        )
        continue
      }
      const dx = old.box.left - box.left,
        dy = old.box.top - box.top
      const from: Keyframe = { transform: 'translate(' + dx + 'px,' + dy + 'px)' }
      const to: Keyframe = { transform: 'none' }
      if (title && (box.width !== old.box.width || box.height !== old.box.height)) {
        from.width = old.box.width + 'px'
        from.height = old.box.height + 'px'
        to.width = box.width + 'px'
        to.height = box.height + 'px'
        if (old.size && size && size !== old.size)
          this.animations.push(title.animate([{ fontSize: old.size }, { fontSize: size }], motion))
      } else if (!dx && !dy) continue
      this.animations.push(el.animate([from, to], motion))
    }
  }

  render() {
    return (
      <div className="shelves" ref={this.root}>
        {this.props.children}
      </div>
    )
  }
}
