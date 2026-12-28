import { useState } from 'react'
import { ArrowLeft, Tv } from 'lucide-react'
import { api, message } from './api'
import { Brand } from './brand'

export function PairTV({ name, initial }: { name: string; initial?: string }) {
  const [code, set] = useState(initial || '')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [done, finish] = useState(false)
  return (
    <main className="signin">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          wait(true)
          try {
            await api('pair', { code })
            finish(true)
          } catch (e) {
            fail(message(e))
          } finally {
            wait(false)
          }
        }}
      >
        <Brand />
        <h2>{done ? 'TV approved' : 'Connect a TV'}</h2>
        {done ? (
          <p>Your TV will sign in as {name} automatically.</p>
        ) : (
          <>
            <p>
              Only approve if this code matches the one on your TV. It will share {name}’s library and watch
              history.
            </p>
            <label>
              <span>TV code</span>
              <input
                required
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={code}
                placeholder="ABCD-2345"
                maxLength={9}
                onChange={(e) => {
                  set(e.target.value.toUpperCase())
                  fail('')
                }}
              />
            </label>
            {error && <small role="alert">{error}</small>}
            <button
              type="submit"
              className="button primary"
              disabled={busy || code.trim().replace('-', '').length !== 8}
            >
              <Tv size={20} />
              Approve TV
            </button>
          </>
        )}
        <a className="back" href="#account">
          <ArrowLeft size={17} /> Back to account
        </a>
      </form>
    </main>
  )
}
