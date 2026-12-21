import { useEffect, useRef, useState } from 'react'
import {
  Captions,
  Clapperboard,
  Film,
  LockKeyhole,
  ScanSearch,
  CircleAlert,
  LoaderCircle,
  Plug,
  type LucideIcon,
} from 'lucide-react'
import { useSetting } from './settings'

declare const __ENV_LOCKS__: Record<string, boolean>
type Integration = {
  id: string
  name: string
  purpose: string
  icon: LucideIcon
  credential?: { variable: string; label: string }
}
const integrations: Integration[] = [
  {
    id: 'tmdb',
    name: 'TMDB',
    purpose: 'Metadata, posters and backdrops',
    icon: Clapperboard,
    credential: { variable: 'TMDB_TOKEN', label: 'Access token' },
  },
  {
    id: 'opensubtitles',
    name: 'OpenSubtitles',
    purpose: 'Subtitle search and downloads',
    icon: Captions,
    credential: { variable: 'OPENSUBTITLES_API_KEY', label: 'API key' },
  },
  { id: 'ffmpeg', name: 'FFmpeg', purpose: 'Seek previews and transcoding', icon: Film },
  { id: 'ffprobe', name: 'FFprobe', purpose: 'Media and codec detection', icon: ScanSearch },
]

type Result = 'idle' | 'busy' | 'success' | 'missing' | 'invalid'

function TestIcon({ state }: { state: Result }) {
  if (state === 'busy') return <LoaderCircle className="spin" size={16} />
  if (state === 'success')
    return (
      <svg aria-hidden="true" className="test-check" viewBox="0 0 20 20" fill="none" stroke="currentColor">
        <rect x="2" y="2" width="16" height="16" rx="4" />
        <path d="m6 10 2.8 2.8 5.5-6" pathLength="1" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  return <Plug size={16} />
}

function IntegrationRow({ service: s }: { service: Integration }) {
  const token = s.credential
  const locked = !!token && __ENV_LOCKS__[token.variable]
  const editable = !!token && !locked
  // Only persist the presence of a working mock configuration. Input values never leave this form.
  const [configured, configure] = useSetting('integration.' + s.id, false)
  const [editing, edit] = useState(false)
  const [saving, setSaving] = useState(false)
  const [result, report] = useState<Result>('idle')
  const field = useRef<HTMLInputElement>(null)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const busy = result === 'busy'
  const failed = result === 'invalid' || result === 'missing'
  const credentialName = token?.label === 'API key' ? 'API key' : 'access token'
  const ready = !token || locked || configured
  const error =
    result === 'missing'
      ? 'Enter an ' + credentialName + ' to test ' + s.name + '.'
      : s.name + ' rejected the ' + credentialName + '. Check the value and try again.'
  const status = busy
    ? 'Testing…'
    : failed
      ? 'Failed'
      : result === 'success'
        ? 'Connected'
        : !ready
          ? 'Not configured'
          : token
            ? 'Configured'
            : 'Available'
  function test(save = false) {
    if (busy) return
    let response: Result = ready ? 'success' : 'missing'
    if (editing && editable) {
      const sample = field.current?.value.trim()
      response = !sample ? 'missing' : sample === 'kino-demo' ? 'success' : 'invalid'
    }
    setSaving(save)
    report('busy')
    timer.current = window.setTimeout(() => {
      if (save && response === 'success' && editable) {
        configure(true)
        edit(false)
      }
      setSaving(false)
      report(response)
    }, 900)
  }
  function editor(open: boolean) {
    edit(open)
    report('idle')
  }
  return (
    <article className="integration" aria-label={s.name}>
      <div className="integration-grid">
        <div className="service">
          <s.icon size={22} />
          <div>
            <strong>{s.name}</strong>
            <small>{s.purpose}</small>
          </div>
        </div>
        <div className="managed">
          {locked && token ? (
            <>
              <span>
                <LockKeyhole size={14} />
                Environment
              </span>
              <code>{token.variable}</code>
            </>
          ) : token ? (
            <>
              <span>Managed in Kino</span>
              <small>
                {token.label}
                {configured ? ' saved' : ''}
              </small>
            </>
          ) : (
            <>
              <span>Local tool</span>
              <small>No key required</small>
            </>
          )}
        </div>
        <div
          className={
            'integration-status ' +
            (failed ? 'error' : result === 'success' ? 'positive' : ready ? '' : 'subtle')
          }
          role="status"
        >
          <i />
          {status}
        </div>
        <div className="integration-actions">
          {editable && (
            <button
              className="change-key"
              aria-label={(editing ? 'Cancel ' : configured ? 'Edit ' : 'Configure ') + s.name}
              aria-expanded={editing}
              disabled={busy}
              onClick={() => editor(!editing)}
            >
              {editing ? 'Cancel' : configured ? 'Edit' : 'Configure'}
            </button>
          )}
          <button
            className={'admin-button test-button ' + result}
            disabled={busy}
            onClick={() => test()}
            aria-label={'Test ' + s.name}
            aria-busy={busy}
          >
            <TestIcon state={result} />
            {busy ? 'Testing' : result === 'success' ? 'Passed' : 'Test'}
          </button>
        </div>
      </div>
      {editable && editing && (
        <form
          className="credential-editor"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            test(true)
          }}
        >
          <label htmlFor={'input-' + s.id}>
            {s.name} {credentialName}
          </label>
          <div>
            <input
              ref={field}
              id={'input-' + s.id}
              type="password"
              autoComplete="new-password"
              placeholder="Demo value only"
              autoFocus
              aria-invalid={failed}
              disabled={busy}
              onChange={() => report('idle')}
            />
            <button className="admin-button save-action" type="submit" disabled={busy}>
              {saving && <LoaderCircle className="spin" size={15} />}Test &amp; save
            </button>
            {configured && (
              <button
                type="button"
                className="remove-key"
                disabled={busy}
                onClick={() => {
                  configure(false)
                  editor(false)
                }}
              >
                Remove
              </button>
            )}
          </div>
          <small>
            Use <code>kino-demo</code> to pass or <code>invalid</code> to simulate rejection. Keep real
            credentials out of the preview.
          </small>
        </form>
      )}
      {failed && (
        <p className="integration-error error" role="alert">
          <CircleAlert size={16} />
          {error}
        </p>
      )}
    </article>
  )
}

export function Integrations() {
  return (
    <>
      <h2>Services and tools</h2>
      <p className="section-note">
        Tests are simulated. Credentials supplied by the environment are read-only in Kino.
      </p>
      <div className="admin-box integration-list">
        <div className="integration-grid column-headings">
          <span>Integration</span>
          <span>Credentials</span>
          <span>Status</span>
          <span>Actions</span>
        </div>
        {integrations.map((service) => (
          <IntegrationRow key={service.id} service={service} />
        ))}
      </div>
    </>
  )
}
