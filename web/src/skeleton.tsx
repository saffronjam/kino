import { useEffect, useState } from 'react'

export function useLoadingDelay() {
  const [visible, show] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => show(true), 300)
    return () => clearTimeout(timer)
  }, [])
  return visible
}

export function Skeleton({ width }: { width: string }) {
  return <span aria-hidden="true" className="skeleton" style={{ width }} />
}
