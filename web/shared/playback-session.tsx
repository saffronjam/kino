import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, Play } from 'lucide-react'

export function CenterPlay({
  play,
  hidden,
  autoFocus,
  label,
}: {
  play: () => void
  hidden?: boolean
  autoFocus?: boolean
  label: string
}) {
  return (
    <button className="mid-play" inert={hidden} autoFocus={autoFocus} onClick={play} aria-label={label}>
      <Play size={34} fill="currentColor" />
    </button>
  )
}

type Props = {
  start: number
  artwork: ReactNode
  back: () => void
  remote?: (listener: (key: string) => void) => () => void
  children: (position: number, expire: (position: number) => void) => ReactNode
}

// Keep fullscreen and the local playhead. Unmounting the player releases its
// decoder, timers, stream handle and trace before Play creates a new session.
export function PlaybackSession({ start, artwork, back, remote, children }: Props) {
  const [session, setSession] = useState({ position: start, expired: false })
  const expire = useCallback((position: number) => setSession({ position, expired: true }), [])
  const play = useCallback(() => setSession((s) => ({ ...s, expired: false })), [])
  useEffect(() => {
    if (!session.expired) return
    if (remote)
      return remote((key) => {
        if (key === 'select' || key === 'play' || key === 'toggle') play()
        if (key === 'back' || key === 'stop') back()
      })
    const exit = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) back()
    }
    window.addEventListener('keydown', exit)
    return () => window.removeEventListener('keydown', exit)
  }, [session.expired, remote, play, back])

  if (!session.expired) return children(session.position, expire)
  return (
    <div className="player playback-resume">
      {artwork}
      {!remote && (
        <div className="play-header">
          <button className="icon-btn" aria-label="Exit player" onClick={back}>
            <ArrowLeft />
          </button>
        </div>
      )}
      <CenterPlay autoFocus play={play} label="Play" />
    </div>
  )
}
