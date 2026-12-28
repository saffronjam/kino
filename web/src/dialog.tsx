import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, X, type LucideIcon } from 'lucide-react'
import { createPortal } from 'react-dom'
import { message } from './api'
import { BusyIcon } from './busy-icon'
import './dialog.css'

export function useModalDialog() {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return ref
}

export function Dialog({
  className = '',
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
  className?: string
}) {
  const ref = useModalDialog()
  const heading = useId()
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLInputElement>('input[name="name"]')?.select()
  }, [ref])
  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={heading}
      className={'kino-dialog ' + className}
      onCancel={(event) => {
        event.stopPropagation()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <div className="dialog-heading">
          <h2 id={heading}>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

export function ActionDialog({
  title,
  action,
  icon: Icon,
  field,
  children,
  submit,
  close,
}: {
  title: string
  action: string
  icon: LucideIcon
  field?: { label: string; value: string; min: number; max: number }
  children?: ReactNode
  submit: (value: string) => Promise<void>
  close: () => void
}) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  return (
    <Dialog title={title} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          wait(true)
          try {
            await submit(String(new FormData(e.currentTarget).get('name') ?? '').trim())
            close()
          } catch (e) {
            fail(message(e))
            wait(false)
          }
        }}
      >
        {children}
        {field && (
          <label>
            {field.label}
            <input
              required={field.min > 0}
              name="name"
              minLength={field.min}
              maxLength={field.max}
              defaultValue={field.value}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button glass" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className={'button ' + (field ? 'primary' : 'danger')}
            disabled={busy}
            aria-busy={busy}
          >
            <BusyIcon icon={Icon} size={17} />
            {action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function CopyButton({
  value,
  label,
  compact = false,
}: {
  value: string
  label: string
  compact?: boolean
}) {
  const [status, set] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (status !== 'copied') return
    const timer = setTimeout(() => set('idle'), 2000)
    return () => clearTimeout(timer)
  }, [status])
  if (typeof navigator.clipboard?.writeText !== 'function' || status === 'failed') {
    if (compact) return status === 'failed' ? <small role="alert">Copy the command manually.</small> : null
    return (
      <label>
        {label} manually
        <textarea
          autoFocus
          readOnly
          rows={3}
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.currentTarget.select()}
        />
      </label>
    )
  }
  const text = status === 'copied' ? 'Copied' : label
  return (
    <button
      type="button"
      autoFocus={!compact}
      className={compact ? 'icon-btn' : 'button primary'}
      aria-label={text}
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          set('copied')
        } catch {
          set('failed')
        }
      }}
    >
      {status === 'copied' ? <Check size={18} /> : <Copy size={18} />}
      {!compact && text}
    </button>
  )
}
