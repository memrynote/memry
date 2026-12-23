import { useCallback, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { AlertCircle, Check, KeyRound, Loader2, Lock, QrCode } from '@/lib/icons'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { useAuth, type WizardVaultSummary } from '@/contexts/auth-context'
import { SETUP_CONFLICT, authService } from '@/services/auth-service'
import { syncService } from '@/services/sync-service'
import { commands } from '../../../../generated/bindings'
import { RecoveryPhraseDisplay } from './recovery-phrase-display'
import { RecoveryPhraseConfirm } from './recovery-phrase-confirm'
import { RecoveryPhraseInput } from './recovery-phrase-input'
import { LinkingCodeEntry } from './linking-code-entry'
import { LinkingPending } from './linking-pending'
import { VaultPickerStep } from './vault-picker-step'
import { QrLinking } from './qr-linking'

const log = createLogger('EncryptionSetupModal')

type ModalStep =
  | 'intro'
  | 'display'
  | 'confirm'
  | 'done'
  | 'done-qr'
  | 'unlock-choice'
  | 'unlock-qr-code'
  | 'unlock-qr-pending'
  | 'unlock-qr-vaults'
  | 'unlock-recovery'

interface LinkingSession {
  sessionId: string
  verificationCode?: string
}

function formatPlanLabel(plan: string | null): string | null {
  if (!plan || plan === 'free') return null
  return plan.charAt(0).toUpperCase() + plan.slice(1)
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
    authState.encryptionState === 'unlock-needed' ? 'unlock-choice' : 'intro'
  )
  const [phrase, setPhrase] = useState<string | null>(null)
  const [isBeginning, setIsBeginning] = useState(false)
  const [beginError, setBeginError] = useState<string | null>(null)
  const [isCompleting, setIsCompleting] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [conflictNotice, setConflictNotice] = useState(false)
  const [linkingSession, setLinkingSession] = useState<LinkingSession | null>(null)
  const [linkingVaults, setLinkingVaults] = useState<WizardVaultSummary[]>([])
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState<string | null>(null)

  // If the account transitions to `unlock-needed` while Mode A is open, switch directly into
  // Mode B without disturbing the post-setup Done / QR views.
  const activeStep: ModalStep =
    authState.encryptionState === 'unlock-needed' &&
    (step === 'intro' || step === 'display' || step === 'confirm')
      ? 'unlock-choice'
      : step

  const isSubmitting = isBeginning || isCompleting || isUnlocking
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

  const handleBeginSetup = useCallback(async () => {
    setIsBeginning(true)
    setBeginError(null)
    try {
      const result = await authService.beginEncryptionSetup()
      if (!result.success) {
        setBeginError(extractErrorMessage(result.error, t('encryptionSetup.intro.beginFailed')))
        return
      }
      setPhrase(result.phrase)
      setStep('display')
    } catch (error: unknown) {
      setBeginError(extractErrorMessage(error, t('encryptionSetup.intro.beginFailed')))
    } finally {
      setIsBeginning(false)
    }
  }, [t])

  const handleCompleteSetup = useCallback(async () => {
    if (isCompleting) return
    setIsCompleting(true)
    setConfirmError(null)
    try {
      const result = await authService.completeEncryptionSetup()
      if (!result.success) {
        if (result.errorCode === SETUP_CONFLICT) {
          setPhrase(null)
          setConflictNotice(true)
          markEncryptionUnlockNeeded()
          setStep('unlock-choice')
          return
        }
        setConfirmError(extractErrorMessage(result.error, t('encryptionSetup.confirm.failed')))
        return
      }
      commands
        .clipboardClearSensitive()
        .catch((error: unknown) => log.warn('the recovery phrase was not cleared', error))
      setPhrase(null)
      markEncryptionReady(result.deviceId, { keepPromptOpen: true })
      setStep('done')
    } catch (error: unknown) {
      setConfirmError(extractErrorMessage(error, t('encryptionSetup.confirm.failed')))
    } finally {
      setIsCompleting(false)
    }
  }, [isCompleting, markEncryptionReady, markEncryptionUnlockNeeded, t])

  const handleUnlockComplete = useCallback(
    (deviceId?: string) => {
      markEncryptionReady(deviceId)
      void syncService.triggerSync().catch(() => {})
    },
    [markEncryptionReady]
  )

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

  const planLabel = formatPlanLabel(authState.billingPlan)
  const introTitle = planLabel
    ? t('encryptionSetup.intro.titleWithPlan', { plan: planLabel })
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
        {activeStep === 'intro' && (
          <div
            data-testid="encryption-setup-step-intro"
            className="flex flex-col items-center gap-6 text-center"
          >
            <div className="flex size-12 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <Lock className="size-6" aria-hidden="true" />
            </div>

            <div className="flex max-w-[480px] flex-col items-center gap-2.5">
              <DialogTitle className="font-serif text-[28px] font-medium leading-[34px] tracking-[-0.015em] text-foreground text-balance">
                {introTitle}
              </DialogTitle>
              <DialogDescription className="text-sm leading-[21px] text-text-secondary text-balance">
                {t('encryptionSetup.intro.description')}
              </DialogDescription>
              <p className="text-[13px] leading-[19px] text-text-secondary text-balance">
                {t('encryptionSetup.intro.detail')}
              </p>
            </div>

            {beginError && (
              <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                {beginError}
              </p>
            )}

            <div className="flex flex-col items-center gap-3 pt-1">
              <Button
                data-testid="encryption-setup-create"
                disabled={isBeginning}
                aria-busy={isBeginning}
                onClick={() => void handleBeginSetup()}
                className="h-[38px] min-w-[200px] px-5 text-sm font-semibold shadow-none"
              >
                {isBeginning ? (
                  <>
                    <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                    {t('encryptionSetup.intro.creating')}
                  </>
                ) : (
                  t('encryptionSetup.intro.create')
                )}
              </Button>
              <button
                type="button"
                data-testid="encryption-setup-not-now"
                disabled={isBeginning}
                onClick={dismissEncryptionPrompt}
                className="rounded-sm text-[13px] font-medium text-text-secondary transition-colors hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('encryptionSetup.intro.notNow')}
              </button>
            </div>
          </div>
        )}

        {activeStep === 'display' && phrase && (
          <div
            data-testid="encryption-setup-step-display"
            className="flex flex-col items-center gap-4"
          >
            <DialogTitle className="sr-only">{t('setup.recovery.displayTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.recovery.displayDescription')}
            </DialogDescription>
            <RecoveryPhraseDisplay phrase={phrase} onContinue={() => setStep('confirm')} />
            <button
              type="button"
              data-testid="encryption-setup-not-now"
              onClick={dismissEncryptionPrompt}
              className="mt-1 rounded-sm text-[13px] font-medium text-text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('encryptionSetup.intro.notNow')}
            </button>
          </div>
        )}

        {activeStep === 'confirm' && phrase && (
          <div
            data-testid="encryption-setup-step-confirm"
            className="flex flex-col items-center gap-4"
          >
            <DialogTitle className="sr-only">{t('setup.recovery.confirmTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.recovery.confirmDescription')}
            </DialogDescription>
            <RecoveryPhraseConfirm
              phrase={phrase}
              onConfirmed={() => void handleCompleteSetup()}
              onBack={() => {
                setConfirmError(null)
                setStep('display')
              }}
              isSubmitting={isCompleting}
              submittingLabel={t('encryptionSetup.confirm.saving')}
            />
            {confirmError && (
              <div
                role="alert"
                className="flex w-full max-w-[460px] flex-col items-center gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-center"
              >
                <p className="text-xs leading-[18px] text-destructive">{confirmError}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="encryption-setup-retry"
                  disabled={isCompleting}
                  onClick={() => void handleCompleteSetup()}
                  className="h-7 px-3 text-xs"
                >
                  {t('encryptionSetup.confirm.retry')}
                </Button>
              </div>
            )}
          </div>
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
                onClick={() => setStep('unlock-qr-code')}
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
            className="mx-auto w-full max-w-[440px]"
          >
            <DialogTitle className="sr-only">{t('setup.linking.codeTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.codeDescription')}
            </DialogDescription>
            <LinkingCodeEntry
              onLinked={(sessionId, verificationCode) => {
                setLinkingSession({ sessionId, verificationCode })
                setStep('unlock-qr-pending')
              }}
              onError={() => {}}
              onBack={() => setStep('unlock-choice')}
            />
          </div>
        )}

        {activeStep === 'unlock-qr-pending' && linkingSession && (
          <div data-testid="encryption-setup-step-unlock-qr-pending">
            <DialogTitle className="sr-only">{t('setup.linking.waitingTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.waitingDescription')}
            </DialogDescription>
            <LinkingPending
              sessionId={linkingSession.sessionId}
              verificationCode={linkingSession.verificationCode}
              onComplete={() => handleUnlockComplete()}
              onPickVaults={(vaults) => {
                setLinkingVaults(vaults)
                setStep('unlock-qr-vaults')
              }}
              onError={() => {}}
              onCancel={() => setStep('unlock-choice')}
            />
          </div>
        )}

        {activeStep === 'unlock-qr-vaults' && linkingSession && (
          <div data-testid="encryption-setup-step-unlock-qr-vaults">
            <DialogTitle className="sr-only">{t('setup.linking.vaultPickerTitle')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('setup.linking.vaultPickerDescription')}
            </DialogDescription>
            <VaultPickerStep
              sessionId={linkingSession.sessionId}
              vaults={linkingVaults}
              onError={() => {}}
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
