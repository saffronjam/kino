import { Metadata } from '../shared/metadata'
import { useEffect, useState } from 'react'
import { ListChecks, RefreshCw, Check } from 'lucide-react'
import { api, message } from './api'
import { Dialog } from './dialog'
import { Toggle } from './toggle'
import { BusyIcon } from './busy-icon'

type Run = (action: string, id: string, value?: unknown) => Promise<boolean>
export type Rule = [id: string, label: string, source: string, mode: string, all: boolean]
type Options = {
  series: number
  count: number
  choices: { mode: string; season: number; number: number; title: string; still?: string }[]
}

export function EpisodeOptions({ id, run, close }: { id: string; run: Run; close: () => void }) {
  const [result, set] = useState<Options>(),
    [mode, choose] = useState(''),
    [all, apply] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  useEffect(() => {
    let current = true
    api<Options>('admin', { action: 'episode-options', id })
      .then((value) => {
        if (current) set(value)
      })
      .catch((e) => {
        if (current) fail(message(e))
      })
    return () => {
      current = false
    }
  }, [id])
  if (error) return <p role="alert">{error}</p>
  if (!result) return <small>Checking episode numbers…</small>
  if (!result.choices.length) return <small>No matching episodes</small>
  async function save() {
    wait(true)
    if (await run('numbering', id, { mode, all, count: result?.count, series: result?.series })) close()
    else fail('Could not save numbering. Reopen to retry.')
    wait(false)
  }
  return (
    <>
      <div>
        {result.choices.map((c) => (
          <button
            type="button"
            className="episode-choice"
            key={c.mode}
            aria-pressed={mode === c.mode}
            onClick={() => choose(c.mode)}
          >
            {c.still && <img src={c.still} alt="" />}
            <span>
              <span className="episode-code">
                S{String(c.season).padStart(2, '0')}E{String(c.number).padStart(2, '0')}
              </span>{' '}
              {c.title}
              <small>{c.mode}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="view-summary">
        <span>
          <strong>Entire series</strong>
          <small>{result.count} files in this source</small>
        </span>
        <Toggle label="Entire series" checked={all} onChange={() => apply(!all)} />
      </div>
      <button className="button primary" disabled={!mode || busy} aria-busy={busy} onClick={save}>
        <BusyIcon icon={Check} size={17} />
        {all ? 'Apply to series' : 'Apply to this file'}
      </button>
    </>
  )
}

export function NumberingRules({ rules, run }: { rules: Rule[]; run: Run }) {
  const [open, show] = useState(false)
  return (
    <>
      <button className="admin-button" onClick={() => show(true)}>
        <ListChecks size={16} />
        Numbering rules
      </button>
      {open && (
        <Dialog title="Numbering rules" close={() => show(false)}>
          {!rules.length && <p>All files use automatic numbering</p>}
          {rules.map(([id, label, source, mode, all]) => (
            <div key={id}>
              <strong>{label}</strong>
              <p>
                <Metadata parts={[mode, all ? 'Entire series' : 'This file', all && '/' + source]} />
              </p>
              <button className="admin-button" onClick={() => run('reset-numbering', id)}>
                <RefreshCw size={16} />
                Reset to automatic
              </button>
            </div>
          ))}
        </Dialog>
      )}
    </>
  )
}
