import { useEffect, useRef, useState } from 'react'
import { Check, ScanQrCode, Tv, X } from 'lucide-react'
import { api, message } from './api'
import { BusyIcon } from './busy-icon'
import { scanTV } from './scan-tv'

export function PairTV({ name, initial, refresh }: { name: string; initial?: string; refresh: () => void }) {
  const [code, set] = useState(initial || '')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [stage, show] = useState<'idle' | 'form' | 'scan' | 'approved'>(
    initial === undefined ? 'idle' : 'form',
  )
  const camera = useRef<HTMLVideoElement>(null)
  const connect = useRef<HTMLButtonElement>(null)
  const canScan = navigator.maxTouchPoints > 0 && !!navigator.mediaDevices?.getUserMedia
  useEffect(() => {
    if (stage === 'approved') {
      // The TV creates its session on the next poll after approval.
      const timer = setTimeout(refresh, 3000)
      return () => clearTimeout(timer)
    }
    if (stage !== 'scan') return
    camera.current!.scrollIntoView({ block: 'center' })
    return scanTV(camera.current!, (value, error) => {
      if (value) set(value)
      fail(error)
      show('form')
    })
  }, [stage, refresh])
  if (stage === 'idle' || stage === 'approved')
    return (
      <div className="account-actions">
        {stage === 'approved' && (
          <span role="status">
            <Check size={16} /> TV approved
          </span>
        )}
        <button ref={connect} className="small-btn" onClick={() => show('form')}>
          <Tv size={16} /> Connect a TV
        </button>
      </div>
    )
  return (
    <form
      className="tv-pair"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy || stage !== 'form') return
        wait(true)
        fail('')
        try {
          await api('pair', { code })
          set('')
          show('approved')
          requestAnimationFrame(() => connect.current?.focus())
        } catch (e) {
          fail(message(e))
        } finally {
          wait(false)
        }
      }}
    >
      <p>Check that the code matches your TV. It will share {name}’s library and watch history.</p>
      {stage === 'scan' ? (
        <video ref={camera} aria-label="Scan the QR code on your TV" muted playsInline />
      ) : (
        <div className="tv-code">
          <label>
            TV code
            <input
              autoFocus={!code}
              required
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={code}
              placeholder="ABCD-2345"
              maxLength={9}
              disabled={busy}
              onChange={(e) => {
                set(e.target.value.toUpperCase())
                fail('')
              }}
            />
          </label>
          {canScan && (
            <button
              className="small-btn"
              aria-label="Scan QR code"
              type="button"
              disabled={busy}
              onClick={() => {
                fail('')
                show('scan')
              }}
            >
              <ScanQrCode size={17} /> <span>Scan QR</span>
            </button>
          )}
        </div>
      )}
      {error && <small role="alert">{error}</small>}
      <div className="account-actions">
        <button
          type="button"
          className="small-btn"
          disabled={busy}
          onClick={() => {
            fail('')
            if (stage === 'scan') show('form')
            else {
              show('idle')
              set('')
              requestAnimationFrame(() => connect.current?.focus())
            }
          }}
        >
          <X size={16} /> {stage === 'scan' ? 'Stop scanning' : 'Cancel'}
        </button>
        {stage === 'form' && (
          <button
            type="submit"
            autoFocus={!!code}
            className="button primary"
            aria-busy={busy}
            disabled={busy || code.trim().replace('-', '').length !== 8}
          >
            <BusyIcon icon={Tv} size={17} /> Approve TV
          </button>
        )}
      </div>
    </form>
  )
}
