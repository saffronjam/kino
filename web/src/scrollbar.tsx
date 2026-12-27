import { useLayoutEffect, useRef, type PointerEvent } from 'react'

// Keep native document scrolling and draw only the desktop scrollbar over the page.
export function PageScrollbar() {
  const ref = useRef<HTMLDivElement>(null)
  const grab = useRef(0)
  useLayoutEffect(() => {
    const track = ref.current!
    const thumb = track.firstElementChild as HTMLElement
    let scale = 0
    const position = () => {
      thumb.style.transform = 'translateY(' + window.scrollY * scale + 'px)'
    }
    const measure = () => {
      const height = document.documentElement.scrollHeight
      const viewport = window.innerHeight
      track.hidden = height <= viewport
      if (track.hidden) return
      const size = Math.max(36, (viewport * viewport) / height)
      thumb.style.height = size + 'px'
      scale = (viewport - size) / (height - viewport)
      position()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(document.body)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', position)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', position)
    }
  }, [])
  function drag(e: PointerEvent<HTMLDivElement>) {
    const track = e.currentTarget
    if (!track.hasPointerCapture(e.pointerId)) return
    const travel = track.clientHeight - track.firstElementChild!.clientHeight
    const range = document.documentElement.scrollHeight - track.clientHeight
    if (travel > 0) window.scrollTo(0, ((e.clientY - grab.current) * range) / travel)
  }
  return (
    <div
      ref={ref}
      className="page-scroll"
      aria-hidden
      onPointerDown={(e) => {
        if (e.button !== 0) return
        const track = e.currentTarget
        const thumb = track.firstElementChild!.getBoundingClientRect()
        grab.current = e.target === track ? thumb.height / 2 : e.clientY - thumb.top
        track.setPointerCapture(e.pointerId)
        drag(e)
      }}
      onPointerMove={drag}
    >
      <div />
    </div>
  )
}
