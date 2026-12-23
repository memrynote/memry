import { useCallback, useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/auth-context'
import { RecoveryPhraseDisplay } from '@/components/sync/recovery-phrase-display'
import { RecoveryPhraseConfirm } from '@/components/sync/recovery-phrase-confirm'
import { RecoveryPhraseInput } from '@/components/sync/recovery-phrase-input'
import { SETUP_CONFLICT, authService } from '@/services/auth-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { AlertCircle, Loader2 } from '@/lib/icons'
import { commands } from '../../../../../generated/bindings'
import type { PlanId } from '../wizard-model'
import { QuietLink, useDeviceLabel } from '../wizard-ui'
import type { StepProps } from './basic-steps'

const log = createLogger('Onboarding:Recovery')
const K = 'onboardingWizard.recovery'
const PLANS: readonly PlanId[] = ['plus', 'pro', 'believer']

type RecoveryPhase = 'loading' | 'error' | 'display' | 'confirm' | 'conflict'

export function RecoveryStep({ state, dispatch }: StepProps): React.JSX.Element {
  const { t } = useT('common')
  const { t: tSettings } = useT('settings')
  const device = useDeviceLabel()
  const auth = useAuth()

  const [phase, setPhase] = useState<RecoveryPhase>('loading')
  const [phrase, setPhrase] = useState<string | null>(null)
  const [beginError, setBeginError] = useState<string | null>(null)
  const [isCompleting, setIsCompleting] = useState(false)
  const [completeError, setCompleteError] = useState<string | null>(null)
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState<string | null>(null)

  const syncDraftPaidPlan = useCallback(() => {
    if (state.draft.paidPlan) return
    const plan = PLANS.find((id) => id === auth.state.billingPlan) ?? null
    if (plan) dispatch({ type: 'update', patch: { paidPlan: plan } })
  }, [auth.state.billingPlan, dispatch, state.draft.paidPlan])

  const begin = useCallback(async () => {
    setPhase('loading')
    setBeginError(null)
    try {
      const result = await authService.beginEncryptionSetup()
      if (!result.success) {
        setBeginError(result.error || null)
        setPhase('error')
        return
      }
      setPhrase(result.phrase)
      setPhase('display')
    } catch (error: unknown) {
      setBeginError(extractErrorMessage(error, ''))
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    let active = true
    void authService
      .beginEncryptionSetup()
      .then((result) => {
        if (!active) return
        if (!result.success) {
          setBeginError(result.error || null)
          setPhase('error')
          return
        }
        setPhrase(result.phrase)
        setPhase('display')
      })
      .catch((error: unknown) => {
        if (!active) return
        setBeginError(extractErrorMessage(error, ''))
        setPhase('error')
      })
    return () => {
      active = false
    }
  }, [])

  const handleComplete = useCallback(async () => {
    if (isCompleting) return
    setIsCompleting(true)
    setCompleteError(null)
    try {
      const result = await authService.completeEncryptionSetup()
      if (!result.success) {
        if (result.errorCode === SETUP_CONFLICT) {
          setPhrase(null)
          auth.markEncryptionUnlockNeeded?.()
          setPhase('conflict')
          return
        }
        setCompleteError(extractErrorMessage(result.error, t(`${K}.completeFailed`)))
        return
      }
      commands
        .clipboardClearSensitive()
        .catch((error: unknown) => log.warn('the recovery phrase was not cleared', error))
      auth.markEncryptionReady?.(result.deviceId)
      syncDraftPaidPlan()
      dispatch({ type: 'next' })
    } catch (error: unknown) {
      setCompleteError(extractErrorMessage(error, t(`${K}.completeFailed`)))
    } finally {
      setIsCompleting(false)
    }
  }, [auth, dispatch, isCompleting, syncDraftPaidPlan, t])

  const handleConflictUnlock = useCallback(
    async (recoveryPhrase: string) => {
      setIsUnlocking(true)
      setUnlockError(null)
      try {
        const linked = await auth.linkViaRecovery(recoveryPhrase)
        auth.markEncryptionReady?.(linked.deviceId)
        syncDraftPaidPlan()
        dispatch({ type: 'next' })
      } catch (error: unknown) {
        setUnlockError(extractErrorMessage(error, tSettings('encryptionSetup.unlock.failed')))
      } finally {
        setIsUnlocking(false)
      }
    },
    [auth, dispatch, syncDraftPaidPlan, tSettings]
  )

  const handleNotNow = useCallback(() => {
    if (auth.dismissEncryptionPrompt) {
      auth.dismissEncryptionPrompt()
    } else {
      void authService.cancelEncryptionSetup().catch(() => {})
    }
    syncDraftPaidPlan()
    dispatch({ type: 'next' })
  }, [auth, dispatch, syncDraftPaidPlan])

  return (
    <div
      data-testid="onboarding-recovery-step"
      className="flex w-full max-w-[600px] flex-col items-center pt-8"
    >
      {phase === 'loading' && (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <Loader2
            className="size-5 animate-spin text-text-tertiary motion-reduce:animate-none"
            aria-hidden="true"
          />
          <p className="text-sm text-text-secondary">{t(`${K}.preparing`)}</p>
        </div>
      )}

      {phase === 'error' && (
        <div className="flex max-w-[420px] flex-col items-center gap-4 py-10 text-center">
          <AlertCircle className="size-6 text-destructive" aria-hidden="true" />
          <p role="alert" className="text-sm text-destructive">
            {beginError || t(`${K}.beginFailed`)}
          </p>
          <div className="flex flex-col items-center gap-3">
            <Button onClick={() => void begin()} className="h-[38px] px-5 text-sm font-semibold">
              {t(`${K}.retry`)}
            </Button>
            <QuietLink onClick={handleNotNow}>{t(`${K}.notNow`)}</QuietLink>
          </div>
        </div>
      )}

      {phase === 'display' && phrase && (
        <>
          <RecoveryPhraseDisplay phrase={phrase} onContinue={() => setPhase('confirm')} />
          <div className="pt-5">
            <QuietLink onClick={handleNotNow}>{t(`${K}.notNow`)}</QuietLink>
          </div>
        </>
      )}

      {phase === 'confirm' && phrase && (
        <>
          <RecoveryPhraseConfirm
            phrase={phrase}
            onConfirmed={() => void handleComplete()}
            onBack={() => {
              setCompleteError(null)
              setPhase('display')
            }}
            isSubmitting={isCompleting}
            submittingLabel={tSettings('encryptionSetup.confirm.saving')}
          />
          {completeError && (
            <div
              role="alert"
              className="mt-4 flex w-full max-w-[460px] flex-col items-center gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-center"
            >
              <p className="text-xs leading-[18px] text-destructive">{completeError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isCompleting}
                onClick={() => void handleComplete()}
                className="h-7 px-3 text-xs"
              >
                {t(`${K}.retry`)}
              </Button>
            </div>
          )}
          {!isCompleting && (
            <div className="pt-4">
              <QuietLink onClick={handleNotNow}>{t(`${K}.notNow`)}</QuietLink>
            </div>
          )}
        </>
      )}

      {phase === 'conflict' && (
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
      )}
    </div>
  )
}
