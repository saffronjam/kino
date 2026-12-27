import { useState, type CSSProperties } from 'react'
import { Moon, Sun } from 'lucide-react'
import type { Preferences } from './settings'

export type Cue = { start: number; end: number; text: string }

// Cues are ordered by start time. A replaced line never appears again.
export function activeCues(cues: Cue[], time: number, policy: string) {
  return cues.filter(({ start, end }, i) => {
    const next = cues[i + 1]?.start
    const trim = policy === 'Newest only' || (policy === 'Trim brief overlaps' && end - next <= 0.2 + 1e-6)
    return time >= start && time < end && !(trim && time >= next)
  })
}

function dialogue(swedish: boolean): Cue[] {
  return [
    { start: 0, end: 4, text: swedish ? 'Ser du det där?' : 'Can you see it?' },
    { start: 3, end: 6, text: swedish ? 'Där vid horisonten.' : 'There on the horizon.' },
    {
      start: 8,
      end: 12,
      text: swedish ? 'Vinden har vänt.\nVi måste gå nu.' : 'The wind has changed.\nWe need to go now.',
    },
    { start: 14, end: 17.15, text: swedish ? 'Är du redo?' : 'Are you ready?' },
    { start: 17, end: 20, text: swedish ? 'Ja.' : 'Yes.' },
  ]
}

export function CaptionsLayer({
  prefs,
  language,
  cues,
  time,
}: {
  prefs: Preferences
  language: string
  cues?: Cue[]
  time: number
}) {
  const active = activeCues(cues ?? dialogue(language === 'Swedish'), cues ? time : time % 24, prefs.overlap)
  if (!active.length || language === 'Off') return null
  const alpha = Math.round((prefs.opacity * 255) / 100)
    .toString(16)
    .padStart(2, '0')
  const outline = '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000'
  return (
    <div
      className={'captions ' + prefs.size.toLowerCase()}
      style={
        {
          '--offset': prefs.position / 100,
          fontFamily:
            prefs.font === 'Sans serif' ? 'inherit' : prefs.font === 'Monospace' ? 'monospace' : 'serif',
          fontWeight: prefs.weight === 'Bold' ? 700 : prefs.weight === 'Regular' ? 400 : 500,
          textShadow:
            prefs.edge === 'Outline' ? outline : prefs.edge === 'Shadow' ? '0 .06em .15em #000' : 'none',
          color: prefs.color,
        } as CSSProperties
      }
    >
      {active.flatMap((cue) =>
        cue.text.split('\n').map((line, i) => (
          <span key={cue.start + '-' + i} style={{ backgroundColor: prefs.background + alpha }}>
            {line}
          </span>
        )),
      )}
    </div>
  )
}

const examples = [
  ['Single', 1],
  ['Multiline', 9],
  ['Overlap', 3.5],
  ['Brief overlap', 17.05],
] as const

export function CaptionPreview({ prefs, cover }: { prefs: Preferences; cover?: string }) {
  const [bright, light] = useState(false)
  const [sample, select] = useState(2)
  return (
    <section className="preview-side">
      <div className="preview-heading">
        <h3>Live preview</h3>
        <div className="switcher">
          <button aria-pressed={!bright} onClick={() => light(false)}>
            <Moon size={14} />
            Dark
          </button>
          <button aria-pressed={bright} onClick={() => light(true)}>
            <Sun size={14} />
            Bright
          </button>
        </div>
      </div>
      <div className="preview-still">
        <div className="preview-backdrop" data-bright={bright}>
          {cover && <img key={cover} alt="" src={cover} onError={(e) => (e.currentTarget.hidden = true)} />}
        </div>
        <CaptionsLayer
          prefs={prefs}
          language={prefs.subtitles === 'Off' ? 'English' : prefs.subtitles}
          time={examples[sample][1]}
        />
      </div>
      <div className="switcher preview-examples">
        {examples.map(([name], i) => (
          <button key={name} onClick={() => select(i)} aria-pressed={sample === i}>
            {name}
          </button>
        ))}
      </div>
      <small>
        {prefs.subtitles === 'Off'
          ? 'Subtitles are off. English is shown for the preview.'
          : prefs.overlap === 'Stack both'
            ? 'When dialogue overlaps, the earlier line stays above the new one.'
            : prefs.overlap === 'Newest only'
              ? 'A new line immediately replaces the previous one.'
              : 'Overlaps up to 200 ms are trimmed. Longer overlaps show both lines.'}
      </small>
    </section>
  )
}
