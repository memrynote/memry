import { useCallback, useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { AlertCircle, Check, KeyRound, Loader2, QrCode } from '@/lib/icons'
import { extractErrorMessage } from '@/lib/ipc-error'
import { useAuth, type WizardVaultSummary } from '@/contexts/auth-context'
import { syncService } from '@/services/sync-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { toPlanId } from '@/components/onboarding-wizard/wizard-model'
import { events } from '../../../../generated/bindings'
import { RecoverySetupFlow } from './recovery-setup-flow'
import { RecoveryPhraseInput } from './recovery-phrase-input'
import { LinkingCodeEntry } from './linking-code-entry'
import { LinkingPending } from './linking-pending'
import { VaultPickerStep } from './vault-picker-step'
import { QrLinking } from './qr-linking'

type ModalStep =
  | 'setup'
  | 'done'
  | 'done-qr'
  | 'unlock-choice'
  | 'unlock-qr-code'
  | 'unlock-qr-pending'
  | 'unlock-qr-finalizing'
  | 'unlock-qr-vaults'
  | 'unlock-recovery'

interface LinkingSession {
  sessionId: string
  verificationCode?: string
}

function UnlockErrorAlert({ error }: { error: string }): React.JSX.Element {
  return (
    <div
      role="alert"
      data-testid="encryption-unlock-error"
      className="flex w-full items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs leading-[18px] text-destructive"
    >
      <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{error}</span>
    </div>
  )
}

export function EncryptionSetupModal(): React.JSX.Element {
  const { t } = useT('settings')
  const {
    state: authState,
    dismissEncryptionPrompt,
    markEncryptionReady,
    markEncryptionUnlockNeeded,
    linkViaRecovery
  } = useAuth()

  const [step, setStep] = useState<ModalStep>(() =>
    authState.encryptionState === 'unlock-needed' ? 'unlock-choice' : 'setup'
  )
  const [isSetupSubmitting, setIsSetupSubmitting] = useState(false)
  const [conflictNotice, setConflictNotice] = useState(false)
  const [linkingSession, setLinkingSession] = useState<LinkingSession | null>(null)
  const [linkingVaults, setLinkingVaults] = useState<WizardVaultSummary[]>([])
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState<string | null>(null)

  // If the account transitions to `unlock-needed` while Mode A is open, switch directly into
  // Mode B without disturbing the post-setup Done / QR views.
  const activeStep: ModalStep =
    authState.encryptionState === 'unlock-needed' && step === 'setup' ? 'unlock-choice' : step

  const isFinalizingQr = activeStep === 'unlock-qr-finalizing' && !unlockError
  const isSubmitting = isSetupSubmitting || isUnlocking || isFinalizingQr
  const isDonePhase = activeStep === 'done' || activeStep === 'done-qr'

  const handleCloseDone = useCallback(() => {
    markEncryptionReady()
  }, [markEncryptionReady])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (open || isSubmitting) return
      if (isDonePhase) {
        handleCloseDone()
        return
      }
      dismissEncryptionPrompt()
    },
    [isSubmitting, isDonePhase, handleCloseDone, dismissEncryptionPrompt]
  )

  const handleSetupComplete = useCallback(
    (deviceId: string) => {
      markEncryptionReady(deviceId, { keepPromptOpen: true })
      setStep('done')
    },
    [markEncryptionReady]
  )

  const handleSetupConflict = useCallback(() => {
    setConflictNotice(true)
    markEncryptionUnlockNeeded()
    setStep('unlock-choice')
  }, [markEncryptionUnlockNeeded])

  const handleUnlockComplete = useCallback(
    (deviceId?: string) => {
      markEncryptionReady(deviceId)
      // Trigger sync directly rather than through `useSync().triggerSync`: the context callback
      // closes over the pre-dispatch `unlock-needed` state until the next render.
      void syncService.triggerSync().catch(() => {})
    },
    [markEncryptionReady]
  )

  const awaitingQrFinalize =
    activeStep === 'unlock-qr-pending' ||
    activeStep === 'unlock-qr-finalizing' ||
    activeStep === 'unlock-qr-vaults'

  useEffect(() => {
    if (!awaitingQrFinalize) return undefined
    return subscribeToEvent(events.syncLinkingFinalizedEvent, ({ deviceId, error }) => {
      if (deviceId) {
        handleUnlockComplete(deviceId)
        return
      }
      setIsUnlocking(false)
      setUnlockError(error ?? t('setup.linking.deviceFailed'))
      setStep('unlock-qr-finalizing')
    })
  }, [awaitingQrFinalize, handleUnlockComplete, t])

  const handleRecoveryUnlock = useCallback(
    async (recoveryPhrase: string) => {
      setIsUnlocking(true)
      setUnlockError(null)
      try {
        const linked = await linkViaRecovery(recoveryPhrase)
        handleUnlockComplete(linked.deviceId)
      } catch (error: unknown) {
        setUnlockError(extractErrorMessage(error, t('encryptionSetup.unlock.failed')))
      } finally {
        setIsUnlocking(false)
      }
    },
    [handleUnlockComplete, linkViaRecovery, t]
  )

  const paidPlan = toPlanId(authState.billingPlan)
  const introTitle = paidPlan
    ? t('encryptionSetup.intro.titleWithPlan', { plan: t(`account.billing.plans.${paidPlan}`) })
    : t('encryptionSetup.intro.titleDefault')

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid="encryption-setup-modal"
        className="max-w-[640px] max-h-[90vh] overflow-y-auto rounded-[20px] p-8 sm:p-10"
        onEscapeKeyDown={(event) => {
          if (isSubmitting) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          if (isSubmitting) event.preventDefault()
        }}
      >
        {activeStep === 'setup' && (
          <RecoverySetupFlow
            entry={{
              mode: 'intro',
              title: introTitle,
              description: t('encryptionSetup.intro.description'),
              detail: t('encryptionSetup.intro.detail'),
              createLabel: t('encryptionSetup.intro.create'),
              creatingLabel: t('encryptionSetup.intro.creating'),
              beginFailedFallback: t('encryptionSetup.intro.beginFailed')
            }}
            completeFailedFallback={t('encryptionSetup.confirm.failed')}
            retryLabel={t('encryptionSetup.confirm.retry')}
            submittingLabel={t('encryptionSetup.confirm.saving')}
            notNowLabel={t('encryptionSetup.intro.notNow')}
            dialogStepLabels={{
              displayTitle: t('setup.recovery.displayTitle'),
              displayDescription: t('setup.recovery.displayDescription'),
              confirmTitle: t('setup.recovery.confirmTitle'),
              confirmDescription: t('setup.recovery.confirmDescription')
            }}
            testIds={{
              intro: 'encryption-setup-step-intro',
              create: 'encryption-setup-create',
              display: 'encryption-setup-step-display',
              confirm: 'encryption-setup-step-confirm',
              retry: 'encryption-setup-retry',
              notNow: 'encryption-setup-not-now'
            }}
            onComplete={handleSetupComplete}
            onConflict={handleSetupConflict}
            onDismiss={dismissEncryptionPrompt}
            onSubmittingChange={setIsSetupSubmitting}
          />
        )}

        {activeStep === 'done' && (
          <div
            data-testid="encryption-setup-step-done"
            className="flex flex-col items-center gap-6 text-center"
          >
            <div className="flex size-12 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <Check className="size-6" aria-hidden="true" />
            </div>

            <div className="flex max-w-[440px] flex-col items-center gap-2">
              <DialogTitle className="font-serif text-[28px] font-medium leading-[34px] tracking-[-0.015em] text-foreground text-balance">
                {t('encryptionSetup.done.title')}
              </DialogTitle>
              <DialogDescription className="text-sm leading-[21px] text-text-secondary text-balance">
                {t('encryptionSetup.done.description')}
              </DialogDescription>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <Button
                data-testid="encryption-setup-done"
                onClick={handleCloseDone}
                className="h-[38px] min-w-[140px] px-5 text-sm font-semibold shadow-none"
              >
                {t('encryptionSetup.done.done')}
              </Button>
              <Button
                variant="outline"
                data-testid="encryption-setup-link-qr"
                onClick={() => setStep('done-qr')}
                className="h-[38px] gap-2 px-4 text-sm font-medium"
              >
                <QrCode className="size-4" aria-hidden="true" />
                {t('encryptionSetup.done.linkAnotherDevice')}
              </Button>
            </div>
          </div>
        )}

        {activeStep === 'done-qr' && (
          <div data-testid="encryption-setup-step-done-qr" className="mx-auto w-full max-w-[380px]">
            <QrLinking onCancel={() => setStep('done')} />
          </div>
        )}

        {activeStep === 'unlock-choice' && (
          <div
            data-testid="encryption-setup-step-unlock-choice"
            className="mx-auto flex w-full max-w-[480px] flex-col items-center gap-6"
          >
            <div className="flex size-12 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <KeyRound className="size-6" aria-hidden="true" />
            </div>

            <div className="flex flex-col items-center gap-2 text-center">
              <DialogTitle className="font-serif text-[26px] font-medium leading-[32px] tracking-[-0.015em] text-foreground text-balance">
                {t('encryptionSetup.unlock.title')}
              </DialogTitle>
              <DialogDescription className="text-sm leading-[21px] text-text-secondary text-balance">
                {t('encryptionSetup.unlock.description')}
              </DialogDescription>
            </div>

            {conflictNotice && (
              <output
                data-testid="encryption-setup-conflict-notice"
                className="block w-full rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-start text-xs leading-[18px] text-foreground"
              >
                {t('encryptionSetup.unlock.conflictNotice')}
              </output>
            )}

            <div className="w-full space-y-3">
              <button
                type="button"
                data-testid="encryption-unlock-qr"
                onClick={() => {
                  setUnlockError(null)
                  setStep('unlock-qr-code')
                }}
                className="group flex w-full items-center gap-4 rounded-xl border border-border bg-background p-4 text-start transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-[var(--tint)]/10">
                  <QrCode className="size-5 text-[var(--tint)]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">
                    {t('encryptionSetup.unlock.qrOption')}
                  </p>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    {t('encryptionSetup.unlock.qrOptionDescription')}
                  </p>
                </div>
              </button>

              <button
                type="button"
                data-testid="encryption-unlock-recovery"
                onClick={() => {
                  setUnlockError(null)
                  setStep('unlock-recovery')
                }}
                className="group flex w-full items-center gap-4 rounded-xl border border-border bg-background p-4 text-start transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface">
                  <KeyRound className="size-5 text-text-secondary" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">
                    {t('encryptionSetup.unlock.recoveryOption')}
                  </p>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    {t('encryptionSetup.unlock.recoveryOptionDescription')}
                  </p>
                </div>
              </button>
            </div>

            <button
              type="button"
              data-testid="encryption-setup-not-now"
              onClick={dismissEncryptionPrompt}
              className="rounded-sm text-[13px] font-medium text-text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('encryptionSetup.unlock.notNow')}
            </button>
          </div>
        )}

        {activeStep === 'unlock-qr-code' && (
          <div
            data-testid="encryption-setup-step-unlock-qr-code"
            className="mx-auto flex w-full max-w-[440px] flex-col gap-4"
          >
            <DialogTitle className="sr-only">{t('setup.linking.codeTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.codeDescription')}
            </DialogDescription>
            {unlockError && <UnlockErrorAlert error={unlockError} />}
            <LinkingCodeEntry
              onLinked={(sessionId, verificationCode) => {
                setUnlockError(null)
                setLinkingSession({ sessionId, verificationCode })
                setStep('unlock-qr-pending')
              }}
              onError={setUnlockError}
              onBack={() => {
                setUnlockError(null)
                setStep('unlock-choice')
              }}
            />
          </div>
        )}

        {activeStep === 'unlock-qr-pending' && linkingSession && (
          <div
            data-testid="encryption-setup-step-unlock-qr-pending"
            className="flex flex-col items-center gap-4"
          >
            <DialogTitle className="sr-only">{t('setup.linking.waitingTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.waitingDescription')}
            </DialogDescription>
            {unlockError && <UnlockErrorAlert error={unlockError} />}
            <LinkingPending
              sessionId={linkingSession.sessionId}
              verificationCode={linkingSession.verificationCode}
              onComplete={() => {
                setUnlockError(null)
                setStep('unlock-qr-finalizing')
              }}
              onPickVaults={(vaults) => {
                setUnlockError(null)
                setLinkingVaults(vaults)
                setStep('unlock-qr-vaults')
              }}
              onError={setUnlockError}
              onCancel={() => {
                setUnlockError(null)
                setLinkingSession(null)
                setStep('unlock-choice')
              }}
            />
          </div>
        )}

        {activeStep === 'unlock-qr-finalizing' && (
          <div
            data-testid="encryption-setup-step-unlock-qr-finalizing"
            className="mx-auto flex w-full max-w-[440px] flex-col items-center gap-4 py-8 text-center"
          >
            <DialogTitle className="sr-only">{t('setup.linking.waitingTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.waitingDescription')}
            </DialogDescription>
            {unlockError ? (
              <>
                <div className="flex size-12 items-center justify-center rounded-xl bg-destructive/10">
                  <AlertCircle className="size-6 text-destructive" aria-hidden="true" />
                </div>
                <UnlockErrorAlert error={unlockError} />
                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                  <Button
                    type="button"
                    data-testid="encryption-unlock-retry"
                    onClick={() => {
                      setUnlockError(null)
                      setLinkingSession(null)
                      setStep('unlock-qr-code')
                    }}
                    className="h-9 px-4 text-sm font-semibold shadow-none"
                  >
                    {t('encryptionSetup.confirm.retry')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="encryption-unlock-back"
                    onClick={() => {
                      setUnlockError(null)
                      setLinkingSession(null)
                      setStep('unlock-choice')
                    }}
                    className="h-9 px-4 text-sm font-medium"
                  >
                    {t('setup.linking.goBack')}
                  </Button>
                </div>
              </>
            ) : (
              <output className="flex flex-col items-center gap-3" aria-live="polite">
                <Loader2
                  className="size-8 animate-spin text-[var(--tint)] motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <p className="text-sm text-text-secondary">{t('setup.linking.finishing')}</p>
              </output>
            )}
          </div>
        )}

        {activeStep === 'unlock-qr-vaults' && linkingSession && (
          <div data-testid="encryption-setup-step-unlock-qr-vaults" className="flex flex-col gap-4">
            <DialogTitle className="sr-only">{t('setup.linking.vaultPickerTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.vaultPickerDescription')}
            </DialogDescription>
            <VaultPickerStep
              sessionId={linkingSession.sessionId}
              vaults={linkingVaults}
              onSubmit={() => setIsUnlocking(true)}
              onError={(error, expired) => {
                setIsUnlocking(false)
                if (expired) {
                  setUnlockError(error)
                  setStep('unlock-qr-finalizing')
                }
              }}
            />
          </div>
        )}

        {activeStep === 'unlock-recovery' && (
          <div data-testid="encryption-setup-step-unlock-recovery">
            <DialogTitle className="sr-only">{t('setup.recovery.inputTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.recovery.inputDescription')}
            </DialogDescription>
            <RecoveryPhraseInput
              onSubmit={(inputPhrase) => void handleRecoveryUnlock(inputPhrase)}
              isLoading={isUnlocking}
              error={unlockError}
              onBack={() => {
                setUnlockError(null)
                setStep('unlock-choice')
              }}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
