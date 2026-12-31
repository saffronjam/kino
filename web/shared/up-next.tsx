import { useLayoutEffect, useRef, useState } from 'react'
import { SkipForward, X } from 'lucide-react'
import { episode, type Media, type Stream } from '../src/api'

// Only a natural end should start the next episode with the controls hidden.
// Keep this choice in the player across the per-episode session remount.
export function useEpisodeHandoff(id: string, finish: (next?: Media) => void) {
  const [autoplayId, setAutoplayId] = useState<string>()
  return {
    startHidden: id === autoplayId,
    advanceTo(next: Media, selectedAt?: number) {
      setAutoplayId(selectedAt === undefined ? next.id : undefined)
      finish(next)
    },
  }
}

// The video may be a native Samsung surface. Fade a black layer above
// it, rather than relying on the decoder to support CSS opacity.
export function useEpisodeTransition(loading: boolean) {
  const shade = useRef<HTMLDivElement>(null)
  // Only uncover the first frame once. Later stalls keep the picture.
  useLayoutEffect(() => {
    if (!loading) shade.current?.classList.add('ready')
  }, [loading])
  const leaving = useRef(false)
  function advance(swap: () => void) {
    if (leaving.current) return
    leaving.current = true
    const node = shade.current
    if (!node || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return swap()
    // Cover the controls as well as the picture before replacing the player.
    node.classList.add('leaving')
    const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 170,
      easing: 'ease-in-out',
      fill: 'forwards',
    })
    fade.onfinish = () => {
      if (node.isConnected) swap()
    }
  }
  return {
    advance,
    leaving,
    shade: <div className="episode-shade" ref={shade} aria-hidden="true" />,
  }
}

// Use episode time throughout, including after a worker or quality change.
// The prompt can appear early, but only the decoder's end advances playback.
export function EpisodePrompt({
  next,
  segments,
  position,
  duration,
  controls,
  tv,
  skip,
  play,
  cancel,
}: {
  next?: Media
  segments?: Stream['segments']
  position: number
  duration: number
  controls: boolean
  tv?: boolean
  skip: (to: number) => void
  play: () => void
  cancel: () => void
}) {
  const { intro, credits } = segments ?? {}
  const remaining = duration - position
  const countdown = remaining <= 20
  if (next && (countdown || (credits && position >= credits.start && position < credits.end)))
    return (
      <div className="up-next" role="group" aria-label="Autoplay">
        <button className="primary" autoFocus={tv} onClick={play} aria-label="Next episode">
          <SkipForward fill="currentColor" />
          <span>
            <strong>
              Next episode
              {countdown && (
                <>
                  {' in '}
                  <span className="countdown">{Math.max(1, Math.ceil(remaining))}s</span>
                </>
              )}
            </strong>
            <small>
              {episode(next)} {next.episode_title}
            </small>
          </span>
        </button>
        <button aria-label="Cancel autoplay" onClick={cancel}>
          <X />
        </button>
      </div>
    )
  if (!intro || position < intro.start || intro.end - position < 8) return null
  return <SkipIntro controls={controls} tv={tv} position={position} skip={() => skip(intro.end - 1)} />
}

function SkipIntro({
  controls,
  tv,
  position,
  skip,
}: {
  controls: boolean
  tv?: boolean
  position: number
  skip: () => void
}) {
  const [entered] = useState(position)
  const button = useRef<HTMLButtonElement>(null)
  const visible = controls || position - entered < 8
  useLayoutEffect(() => {
    if (tv && visible && !controls) button.current?.focus({ preventScroll: true })
  }, [tv, visible, controls])
  return (
    <div className="up-next skip-intro" inert={!visible}>
      <button ref={button} className="primary" disabled={!visible} onClick={skip}>
        <SkipForward fill="currentColor" /> Skip intro
      </button>
    </div>
  )
}
