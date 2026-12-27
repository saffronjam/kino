import { LoaderCircle, type LucideIcon } from 'lucide-react'

// Keep both icons in the same slot while the button's aria-busy state changes.
export function BusyIcon({ icon: Icon, size }: { icon: LucideIcon; size?: number }) {
  return (
    <span className="busy-icon" aria-hidden>
      <Icon size={size} />
      <LoaderCircle size={size} className="spin" />
    </span>
  )
}
