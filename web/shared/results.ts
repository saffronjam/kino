import { useLayoutEffect, useRef } from 'react'

// Fade only the results, keeping controls, focus and existing images intact.
export function useResultsTransition(genre: string, order: string, hideWatched?: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    const node = ref.current
    if (!node || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const motion = node.animate([{ opacity: 0.45 }, { opacity: 1 }], {
      duration: 260,
      easing: 'cubic-bezier(0.3, 0.1, 0.3, 1)',
    })
    // A large mosaic may take a frame to lay out and paint on Tizen.
    // Start the fade clock after that paint so it can't consume the animation.
    motion.pause()
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => motion.play())
    })
    return () => {
      cancelAnimationFrame(frame)
      motion.cancel()
    }
  }, [genre, order, hideWatched])
  return ref
}
