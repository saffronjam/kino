import type { ReactNode } from 'react'
import './admin-table.css'

export function AdminTable({
  title,
  actions,
  columns,
  empty,
  children,
}: {
  title: string
  actions?: ReactNode
  columns: string[]
  empty?: string
  children: ReactNode
}) {
  return (
    <>
      <div className="table-heading">
        <h1>{title}</h1>
        {actions && <div className="table-actions">{actions}</div>}
      </div>
      <div className="admin-box table-panel">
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
