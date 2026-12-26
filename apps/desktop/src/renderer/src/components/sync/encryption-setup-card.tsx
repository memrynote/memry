import { useT } from '@memry/i18n/renderer'
import { Button } from '@/components/ui/button'
import { KeyRound, Lock } from '@/lib/icons'

interface EncryptionSetupCardProps {
  mode: 'setup-needed' | 'unlock-needed'
  onAction: () => void
}

/**
 * Calm notice in Settings -> Account when a paid account still needs its recovery key created
 * or unlocked on this device before encrypted sync can start.
 */
export function EncryptionSetupCard({
  mode,
  onAction
}: EncryptionSetupCardProps): React.JSX.Element {
  const { t } = useT('settings')
  const isUnlock = mode === 'unlock-needed'
  const Icon = isUnlock ? KeyRound : Lock

  return (
    <div data-testid="encryption-setup-card" className="space-y-3 py-3.5">
      <div className="flex items-start gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400">
          <Icon className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 space-y-1">
          <div className="font-medium text-[13px]/4 text-foreground">
            {t(isUnlock ? 'encryptionSetup.card.unlockTitle' : 'encryptionSetup.card.setupTitle')}
          </div>
          <div className="text-xs/4 text-muted-foreground">
            {t(
              isUnlock
                ? 'encryptionSetup.card.unlockDescription'
                : 'encryptionSetup.card.setupDescription'
            )}
          </div>
        </div>
      </div>

      <div className="ps-11">
        <Button
          variant="default"
          size="sm"
          data-testid="encryption-setup-card-action"
          onClick={onAction}
          className="h-7 shrink-0 px-3 text-xs/4"
        >
          {t(isUnlock ? 'encryptionSetup.card.unlockAction' : 'encryptionSetup.card.setupAction')}
        </Button>
      </div>
    </div>
  )
}
