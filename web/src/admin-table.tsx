import { useLayoutEffect, useRef, type ReactNode } from 'react'
import './admin-table.css'

export function AdminTable({
  title,
  className = '',
  resultKey,
  busy,
  actions,
  columns,
  empty,
  children,
}: {
  title: string
  className?: string
  resultKey?: string
  busy?: boolean
  actions?: ReactNode
  columns: string[]
  empty?: string
  children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  const previous = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (!resultKey) return
    const box = panel.current!
    const body = box.querySelector('tbody')!
    // Track the painted height even during a resize or an interrupted filter change.
    const observer = new ResizeObserver(() => {
      previous.current = box.offsetHeight
    })
    observer.observe(box)
    const from = previous.current
    const height = box.offsetHeight
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => observer.disconnect()
    const resize = box.animate([{ height: from + 'px' }, { height: height + 'px' }], {
      duration: 240,
      easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)',
    })
    const reveal = body.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
    return () => {
      observer.disconnect()
      resize.cancel()
      reveal.cancel()
    }
  }, [resultKey])
  return (
    <>
      <div className="table-heading">
        <h1>{title}</h1>
        {actions && <div className="table-actions">{actions}</div>}
      </div>
      <div ref={panel} className={'admin-box table-panel ' + className} aria-busy={busy}>
        <table aria-label={title}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th scope="col" key={column}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {empty ? (
              <tr>
                <td className="table-empty" colSpan={columns.length}>
                  {empty}
                </td>
              </tr>
            ) : (
              children
            )}
          </tbody>
        </table>
      </div>
    </>
  )
}
