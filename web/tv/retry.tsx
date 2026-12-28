import { useEffect, useState } from 'react'
import { CircleAlert, RefreshCw } from 'lucide-react'

function brief(error: string) {
  if (error.includes('expired')) return 'Code expired'
  if (error.includes('update')) return 'Update server'
  if (error.startsWith('Update Kino TV')) return 'Update app'
  if (error.includes('reach Kino')) return 'Kino offline'
  if (error.includes('Too many')) return 'Please wait'
  if (error.includes('compatible stream')) return 'No stream'
  return 'Unavailable'
}

// Keep the focused button mounted across failures. Even an instant refusal
// gets one full turn of the refresh icon before the error fades in.
export function RetryButton({
  busy,
  error,
  retry,
  label = 'Try again',
}: {
  busy: boolean
  error: string
  retry: () => void
  label?: string
}) {
  const [turn, spin] = useState(false)
  const [feedback, show] = useState(true)
  const pending = busy || turn
  useEffect(() => {
    if (!turn) return
    const id = setTimeout(() => spin(false), 1000)
    return () => clearTimeout(id)
  }, [turn])
  useEffect(() => {
    if (pending || !feedback) return
    const id = setTimeout(() => show(false), 2000)
    return () => clearTimeout(id)
  }, [feedback, pending])
  const failed = !pending && feedback && !!error
  const text = pending ? 'Connecting…' : failed ? brief(error) : label
  return (
    <button
      className="tv-retry"
      autoFocus
      data-start
      aria-busy={pending}
      aria-disabled={pending}
      data-error={failed}
      aria-label={text}
      onClick={() => {
        if (pending) return
        spin(true)
        show(true)
        retry()
      }}
    >
      <span className="retry-icon" aria-hidden="true">
        <RefreshCw />
        <CircleAlert />
      </span>
      <span className="retry-label" aria-live="polite">
        <span aria-hidden={pending || failed}>{label}</span>
        <span aria-hidden={!pending}>Connecting…</span>
        <span aria-hidden={!failed}>{brief(error)}</span>
      </span>
    </button>
  )
}
