import { useCallback, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { useAuth } from '@/contexts/auth-context'
import { RecoverySetupFlow } from '@/components/sync/recovery-setup-flow'
import { RecoveryPhraseInput } from '@/components/sync/recovery-phrase-input'
import { extractErrorMessage } from '@/lib/ipc-error'
import { toPlanId } from '../wizard-model'
import { QuietLink, useDeviceLabel } from '../wizard-ui'
import type { StepProps } from './basic-steps'

const K = 'onboardingWizard.recovery'

export interface RecoveryStepProps extends StepProps {
  onBusyChange?: (busy: boolean) => void
}

export function RecoveryStep({
  state,
  dispatch,
  onBusyChange
}: RecoveryStepProps): React.JSX.Element {
  const { t } = useT('common')
  const { t: tSettings } = useT('settings')
  const device = useDeviceLabel()
  const auth = useAuth()

  const [conflict, setConflict] = useState(false)
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState<string | null>(null)

  const syncDraftPaidPlan = useCallback(() => {
    if (state.draft.paidPlan) return
    const plan = toPlanId(auth.state.billingPlan)
    if (plan) dispatch({ type: 'update', patch: { paidPlan: plan } })
  }, [auth.state.billingPlan, dispatch, state.draft.paidPlan])

  const handleComplete = useCallback(
    (deviceId: string) => {
      auth.markEncryptionReady(deviceId)
      syncDraftPaidPlan()
      dispatch({ type: 'next' })
    },
    [auth, dispatch, syncDraftPaidPlan]
  )

  const handleConflict = useCallback(() => {
    auth.markEncryptionUnlockNeeded()
    setConflict(true)
  }, [auth])

  const handleConflictUnlock = useCallback(
    async (recoveryPhrase: string) => {
      setIsUnlocking(true)
      setUnlockError(null)
      onBusyChange?.(true)
      try {
        const linked = await auth.linkViaRecovery(recoveryPhrase)
        auth.markEncryptionReady(linked.deviceId)
        syncDraftPaidPlan()
        dispatch({ type: 'next' })
      } catch (error: unknown) {
        setUnlockError(extractErrorMessage(error, tSettings('encryptionSetup.unlock.failed')))
      } finally {
        setIsUnlocking(false)
        onBusyChange?.(false)
      }
    },
    [auth, dispatch, onBusyChange, syncDraftPaidPlan, tSettings]
  )

  const handleNotNow = useCallback(() => {
    auth.dismissEncryptionPrompt()
    syncDraftPaidPlan()
    dispatch({ type: 'next' })
  }, [auth, dispatch, syncDraftPaidPlan])

  return (
    <div
      data-testid="onboarding-recovery-step"
      className="flex w-full max-w-[600px] flex-col items-center pt-8"
    >
      {conflict ? (
        <div className="flex w-full flex-col items-center gap-5">
          <output
            data-testid="onboarding-recovery-conflict-notice"
            className="block w-full max-w-[480px] rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-start text-xs leading-[18px] text-foreground"
          >
            {t(`${K}.conflictNotice`, { device })}
          </output>
          <RecoveryPhraseInput
            onSubmit={(inputPhrase) => void handleConflictUnlock(inputPhrase)}
            isLoading={isUnlocking}
            error={unlockError}
            onBack={handleNotNow}
          />
          {!isUnlocking && (
            <div className="pt-1">
              <QuietLink onClick={handleNotNow}>{t(`${K}.notNow`)}</QuietLink>
            </div>
          )}
        </div>
      ) : (
        <RecoverySetupFlow
          entry={{
            mode: 'auto',
            preparingLabel: t(`${K}.preparing`),
            beginFailedFallback: t(`${K}.beginFailed`),
            retryLabel: t(`${K}.retry`)
          }}
          completeFailedFallback={t(`${K}.completeFailed`)}
          retryLabel={t(`${K}.retry`)}
          submittingLabel={tSettings('encryptionSetup.confirm.saving')}
          notNowLabel={t(`${K}.notNow`)}
          notNowUnderline
          showNotNowOnConfirm
          onComplete={handleComplete}
          onConflict={handleConflict}
          onDismiss={handleNotNow}
          onSubmittingChange={onBusyChange}
        />
      )}
    </div>
  )
}
