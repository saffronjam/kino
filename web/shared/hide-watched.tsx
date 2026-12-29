import { Eye, EyeOff } from 'lucide-react'

export function HideWatched({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  const Icon = checked ? EyeOff : Eye
  return (
    <button
      type="button"
      className="icon-btn hide-watched"
      aria-label="Hide watched movies"
      aria-pressed={checked}
      onClick={() => onChange(!checked)}
    >
      <Icon aria-hidden="true" size={19} />
    </button>
  )
}
