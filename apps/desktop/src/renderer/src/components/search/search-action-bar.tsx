import { cn } from '@/lib/utils'
import { SearchKbd } from './search-row'

export interface SearchAction {
  label: string
  keyLabel: string
  onRun: () => void
}

interface SearchActionBarProps {
  leading: SearchAction
  status: React.ReactNode
  secondary: SearchAction | null
  primary: SearchAction | null
}

function ActionButton({
  action,
  strong
}: {
  action: SearchAction
  strong?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={action.onRun}
      className={cn(
        'flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-xs leading-4 transition-colors',
        strong
          ? 'bg-surface-active font-medium text-foreground hover:bg-border'
          : 'text-text-secondary hover:bg-surface-active hover:text-foreground'
      )}
    >
      {action.label}
      <SearchKbd className="bg-background text-text-secondary">{action.keyLabel}</SearchKbd>
    </button>
  )
}

/** Raycast-style footer: what Enter does now, and how to get elsewhere. */
export function SearchActionBar({
  leading,
  status,
  secondary,
  primary
}: SearchActionBarProps): React.JSX.Element {
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-2.5 py-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <ActionButton action={leading} />
        <div className="min-w-0 truncate text-xs leading-4 text-text-tertiary">{status}</div>
      </div>
      <div className="ms-auto flex flex-wrap items-center gap-1">
        {secondary && <ActionButton action={secondary} />}
        {primary && <ActionButton action={primary} strong />}
      </div>
    </div>
  )
}
