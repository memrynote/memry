import { useT } from '@memry/i18n/renderer'
import { cn } from '@/lib/utils'
import { useAuth } from '@/contexts/auth-context'
import { pendingEncryptionAction } from '@/contexts/auth-reducer'

const ROW =
  'flex h-7 w-full items-center gap-1.5 rounded-[5px] ps-1 pe-2.5 text-[13px] leading-4 font-medium text-sidebar-foreground'

/**
 * Quiet 28px sidebar footer row matching `SidebarUpdateRow` geometry. Visible whenever a signed-in
 * paid account still needs its recovery key created or unlocked on this device.
 */
export function SidebarEncryptionSetupRow(): React.JSX.Element | null {
  const { t } = useT('common')
  const auth = useAuth()
  if (auth.state.status !== 'authenticated') return null

  const action = pendingEncryptionAction(auth.state.encryptionState)
  if (!action) return null

  const label = t(
    action === 'unlock-needed'
      ? 'encryptionSetup.sidebar.unlockNeeded'
      : 'encryptionSetup.sidebar.setupNeeded'
  )

  return (
    <div className="mb-1 h-7">
      <button
        type="button"
        data-testid="sidebar-encryption-setup-row"
        aria-label={label}
        title={label}
        onClick={auth.openEncryptionPrompt}
        className={cn(
          ROW,
          'hover:bg-sidebar-accent transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        )}
      >
        <span className="flex w-4 shrink-0 items-center justify-center" aria-hidden="true">
          <span className="size-1.5 rounded-full bg-amber-500" />
        </span>
        <span className="truncate text-start group-data-[collapsible=icon]:hidden">{label}</span>
      </button>
    </div>
  )
}
